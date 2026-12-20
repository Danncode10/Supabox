import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { localPath } from "@/lib/local-paths";
import { LOCAL_USER } from "./mode";

/**
 * Metadata store for Drive/local mode:
 * - On localhost (`VERCEL !== "1"`): persists in `./data/supabox.json` (single local folder).
 * - On Vercel / multi-user cloud (`VERCEL === "1"` or explicit workspace ID): isolates every
 *   browser session by its random `supabox_ws` HttpOnly cookie under `/tmp/supabox-ws/<wsId>/`
 *   and an isolated per-workspace in-memory Map so different developers NEVER share data.
 */
export type Row = Record<string, unknown>;
export const TABLES = ["profiles", "datasets", "classes", "images", "annotations", "dataset_shares"] as const;
export type Table = (typeof TABLES)[number];
export type Db = Record<Table, Row[]> & { folders: Record<string, string> };

export class DbError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
  }
}

const WS_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const IS_CLOUD_ISOLATED = process.env.VERCEL === "1" || process.env.SUPABOX_ISOLATE_WORKSPACES === "1";

const g = globalThis as typeof globalThis & {
  __supaboxWorkspaceAls?: AsyncLocalStorage<string>;
  __supaboxLocalDbs?: Map<string, { root: string; db: Db }>;
  __supaboxDataRoot?: string;
};

const workspaceAls = (g.__supaboxWorkspaceAls ??= new AsyncLocalStorage<string>());
const dbCache = (g.__supaboxLocalDbs ??= new Map<string, { root: string; db: Db }>());

export function isValidWorkspaceId(id: string | undefined | null): id is string {
  return typeof id === "string" && WS_ID_RE.test(id);
}

/** Runs `fn` scoped to a specific per-browser workspace ID (used on Vercel / isolated mode). */
export function runWithWorkspace<T>(workspaceId: string | null | undefined, fn: () => T): T {
  const safeId = isValidWorkspaceId(workspaceId) ? workspaceId.toLowerCase() : "default";
  return workspaceAls.run(safeId, fn);
}

export function currentWorkspaceId(): string {
  return workspaceAls.getStore() ?? "default";
}

export function isWorkspaceWarm(workspaceId: string): boolean {
  const safeId = isValidWorkspaceId(workspaceId) ? workspaceId.toLowerCase() : "default";
  return dbCache.has(safeId);
}

export function evictWorkspace(workspaceId: string): void {
  const safeId = isValidWorkspaceId(workspaceId) ? workspaceId.toLowerCase() : "default";
  dbCache.delete(safeId);
}

export function dataRoot(): string {
  if (IS_CLOUD_ISOLATED) {
    const ws = currentWorkspaceId();
    return path.join(os.tmpdir(), "supabox-ws", ws);
  }
  return g.__supaboxDataRoot ?? (process.env.SUPABOX_DATA_DIR || localPath("data"));
}

/** Load another folder (localhost desktop mode only). */
export function setDataRoot(dir: string) {
  const before = g.__supaboxDataRoot;
  g.__supaboxDataRoot = dir;
  try {
    getDb();
  } catch (e) {
    g.__supaboxDataRoot = before;
    throw e;
  }
}

const file = () => path.join(dataRoot(), "supabox.json");

function emptyDb(): Db {
  return {
    profiles: [{ id: LOCAL_USER.id, email: LOCAL_USER.email, display_name: "Local", role: "admin", created_at: LOCAL_USER.created_at }],
    datasets: [],
    classes: [],
    images: [],
    annotations: [],
    dataset_shares: [],
    folders: {},
  };
}

export function getDb(): Db {
  const ws = IS_CLOUD_ISOLATED ? currentWorkspaceId() : "default";
  const root = dataRoot();
  const cached = dbCache.get(ws);
  if (cached?.root === root) return cached.db;
  let db: Db;
  try {
    db = { ...emptyDb(), ...(JSON.parse(readFileSync(file(), "utf8")) as Partial<Db>) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Cannot read ${file()}: ${(e as Error).message}`);
    db = emptyDb();
  }
  dbCache.set(ws, { root, db });
  return db;
}

/** Run a change on a copy, then save it. Nothing is kept if the change or the save fails. */
export function change<T>(fn: (db: Db) => T): T {
  const ws = IS_CLOUD_ISOLATED ? currentWorkspaceId() : "default";
  const root = dataRoot();
  const next = structuredClone(getDb());
  const out = fn(next);
  try {
    mkdirSync(root, { recursive: true });
    const tmp = `${file()}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 1));
    renameSync(tmp, file());
  } catch (e) {
    // On read-only serverless environments outside /tmp, keep in-memory cache (Google Drive holds durable truth).
    if ((e as NodeJS.ErrnoException).code !== "EROFS") throw e;
  }
  dbCache.set(ws, { root, db: next });
  return out;
}

/** Folder of a dataset, named after it when it was created: data/empty-pots-1a2b3c4d. */
export function datasetDir(datasetId: string): string {
  const id = datasetId.toLowerCase();
  const name = getDb().folders[id] ?? id.replace(/[^a-z0-9-]/g, "");
  return path.join(dataRoot(), name);
}

function folderName(name: string, id: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return `${slug || "dataset"}-${id.slice(0, 8)}`;
}

const DEFAULTS: Record<Table, () => Row> = {
  profiles: () => ({ display_name: null, role: "labeler" }),
  datasets: () => ({ name_prefix: "image", next_number: 1, number_pad: 0, status: "active", created_by: null, last_exported_at: null }),
  classes: () => ({ color: "#ff5a5f" }),
  images: () => ({ status: "unlabeled", labeled_by: null, labeled_at: null }),
  annotations: () => ({ created_by: null }),
  dataset_shares: () => ({ role: "tester", active: true }),
};

function check(db: Db, table: Table, row: Row) {
  const clash = (cols: string[]) => db[table].some((r) => r.id !== row.id && cols.every((c) => r[c] === row[c]));
  const unique = (cols: string[]) => {
    if (clash(cols)) throw new DbError("23505", `duplicate key value violates unique constraint (${cols.join(", ")})`, 409);
  };
  const parent = (t: Table, col: string) => {
    if (!db[t].some((r) => r.id === row[col])) throw new DbError("23503", `${col} does not exist in ${t}`, 409);
  };
  const bad = (msg: string) => {
    throw new DbError("23514", msg);
  };
  if (table === "datasets") {
    if (!String(row.name ?? "").trim()) bad("name is required");
    if (!/^[A-Za-z0-9_-]+$/.test(String(row.name_prefix))) bad("name_prefix has characters that are not allowed");
    if (!Number.isInteger(row.next_number) || (row.next_number as number) < 0) bad("next_number must be 0 or more");
  } else if (table === "classes") {
    if (!String(row.name ?? "").trim()) bad("name is required");
    parent("datasets", "dataset_id");
    unique(["dataset_id", "name"]);
    unique(["dataset_id", "idx"]);
  } else if (table === "images") {
    parent("datasets", "dataset_id");
    unique(["dataset_id", "name"]);
  } else if (table === "annotations") {
    parent("images", "image_id");
    parent("classes", "class_id");
    const [x, y, w, h] = ["x", "y", "w", "h"].map((c) => Number(row[c]));
    if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1 && w > 0 && w <= 1 && h > 0 && h <= 1)) bad("box is outside the image");
  } else if (table === "dataset_shares") {
    parent("datasets", "dataset_id");
    if (!String(row.username ?? "").trim()) bad("username is required");
    if (row.role !== "tester" && row.role !== "labeler") bad("role must be tester or labeler");
    unique(["dataset_id", "username"]);
  }
}

export function insertRows(db: Db, table: Table, rows: Row[]): Row[] {
  return rows.map((r) => {
    const row: Row = { id: randomUUID(), created_at: new Date().toISOString(), ...DEFAULTS[table](), ...r };
    if (db[table].some((o) => o.id === row.id)) throw new DbError("23505", "duplicate id", 409);
    check(db, table, row);
    db[table].push(row);
    if (table === "datasets") db.folders[String(row.id)] = folderName(String(row.name), String(row.id));
    return row;
  });
}

export function updateRows(db: Db, table: Table, rows: Row[], patch: Row): Row[] {
  for (const row of rows) {
    Object.assign(row, patch, { id: row.id });
    check(db, table, row);
  }
  return rows;
}

export function deleteRows(db: Db, table: Table, rows: Row[]): Row[] {
  const ids = new Set(rows.map((r) => r.id));
  if (table === "profiles") throw new DbError("42501", "Local mode has one user", 403);
  if (table === "classes" && db.annotations.some((a) => ids.has(a.class_id))) {
    throw new DbError("23503", "This class is still used by boxes", 409);
  }
  db[table] = db[table].filter((r) => !ids.has(r.id));
  if (table === "datasets") {
    const gone = new Set(db.images.filter((i) => ids.has(i.dataset_id)).map((i) => i.id));
    db.annotations = db.annotations.filter((a) => !gone.has(a.image_id));
    db.images = db.images.filter((i) => !ids.has(i.dataset_id));
    db.classes = db.classes.filter((c) => !ids.has(c.dataset_id));
    db.dataset_shares = db.dataset_shares.filter((s) => !ids.has(s.dataset_id));
  } else if (table === "images") {
    db.annotations = db.annotations.filter((a) => !ids.has(a.image_id));
  }
  return rows;
}
