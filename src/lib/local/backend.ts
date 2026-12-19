import "server-only";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { LOCAL_API_PATH, LOCAL_USER } from "./mode";
import { change, datasetDir, DbError, deleteRows, getDb, insertRows, TABLES, updateRows, type Db, type Row, type Table } from "./store";

/**
 * Answers the Supabase requests this app makes (tables, the three SQL functions, the images
 * bucket) from the local data folder, so the rest of the app runs unchanged in local mode.
 * It covers what Supabox uses, not all of Supabase: anything else returns 404 or 400.
 */
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

// ------------------------------------------------------------------ tables
const CONTROL = new Set(["select", "order", "limit", "offset", "columns", "on_conflict"]);

function splitList(v: string): string[] {
  return (v.match(/"(?:[^"\\]|\\.)*"|[^,]+/g) ?? []).map((s) => s.trim().replace(/^"(.*)"$/, "$1").replace(/\\(.)/g, "$1"));
}

function matcher(expr: string): (v: unknown) => boolean {
  const dot = expr.indexOf(".");
  const op = expr.slice(0, dot);
  const arg = expr.slice(dot + 1);
  const str = (v: unknown) => (v == null ? null : String(v));
  if (op === "eq") return (v) => str(v) === arg;
  if (op === "neq") return (v) => v != null && str(v) !== arg;
  if (op === "is" && arg === "null") return (v) => v == null;
  if (op === "in") {
    const set = new Set(splitList(arg.replace(/^\(|\)$/g, "")));
    return (v) => v != null && set.has(String(v));
  }
  throw new DbError("PGRST100", `Local mode does not support the filter "${expr}"`);
}

/** A column, or a column of the parent row: "images.dataset_id" on annotations. */
function read(db: Db, table: Table, row: Row, col: string): unknown {
  if (table === "annotations" && col.startsWith("images.")) {
    return db.images.find((i) => i.id === row.image_id)?.[col.slice(7)];
  }
  if (col.includes(".")) throw new DbError("PGRST100", `Local mode does not support the column "${col}"`);
  return row[col];
}

function filterRows(db: Db, table: Table, q: URLSearchParams): Row[] {
  let rows = db[table];
  for (const [col, expr] of q) {
    if (CONTROL.has(col)) continue;
    const ok = matcher(expr);
    rows = rows.filter((r) => ok(read(db, table, r, col)));
  }
  return rows;
}

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return (a as string | number) < (b as string | number) ? -1 : 1;
}

function project(rows: Row[], select: string | null): Row[] {
  const cols = (select ?? "*").split(",").map((c) => c.trim()).filter((c) => c && !c.includes("("));
  if (cols.includes("*")) return rows.map((r) => ({ ...r }));
  return rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c] ?? null])));
}

/** Shape rows the way the client asked: a list, or exactly one object for .single(). */
function reply(request: Request, rows: Row[], status: number, headers: Record<string, string> = {}): Response {
  if ((request.headers.get("accept") ?? "").includes("vnd.pgrst.object+json")) {
    if (rows.length !== 1) {
      return json({ code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `Results contain ${rows.length} rows`, hint: null }, 406);
    }
    return json(rows[0], status, headers);
  }
  return json(rows, status, headers);
}

async function tables(request: Request, table: string, q: URLSearchParams): Promise<Response> {
  if (!(TABLES as readonly string[]).includes(table)) return json({ code: "42P01", message: `No table ${table}` }, 404);
  const t = table as Table;
  const method = request.method;
  const wantsRows = (request.headers.get("prefer") ?? "").includes("return=representation");

  if (method === "GET" || method === "HEAD") {
    const db = getDb();
    const all = filterRows(db, t, q);
    const order = (q.get("order") ?? "").split(",").filter(Boolean).map((o) => o.split("."));
    const sorted = order.length
      ? [...all].sort((a, b) => {
          for (const [col, dir] of order) {
            const c = compare(a[col], b[col]);
            if (c) return dir === "desc" ? -c : c;
          }
          return 0;
        })
      : all;
    const from = Number(q.get("offset") ?? 0);
    const limit = q.has("limit") ? Number(q.get("limit")) : sorted.length;
    const page = sorted.slice(from, from + limit);
    const range = { "Content-Range": `${page.length ? `${from}-${from + page.length - 1}` : "*"}/${all.length}` };
    if (method === "HEAD") return new Response(null, { status: 200, headers: range });
    return reply(request, project(page, q.get("select")), 200, range);
  }

  const body = method === "DELETE" ? null : ((await request.json()) as Row | Row[]);
  const rows = change((db) => {
    if (method === "POST") return insertRows(db, t, Array.isArray(body) ? body : [body as Row]);
    const hit = filterRows(db, t, q);
    if (method === "PATCH") return updateRows(db, t, hit, body as Row);
    if (method === "DELETE") return deleteRows(db, t, hit);
    throw new DbError("PGRST105", "Method not allowed", 405);
  });
  const status = method === "POST" ? 201 : 200;
  if (!wantsRows) return new Response(null, { status: method === "POST" ? 201 : 204 });
  return reply(request, project(rows, q.get("select")), status);
}

// --------------------------------------------------------------- functions
async function rpc(request: Request, name: string): Promise<Response> {
  const a = ((await request.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const dataset = (db: Db) => {
    const d = db.datasets.find((r) => r.id === a.p_dataset);
    if (!d) throw new DbError("P0002", "dataset not found", 404);
    return d;
  };
  switch (name) {
    case "is_admin":
    case "is_member":
      return json(true);
    case "allocate_image_numbers": {
      const n = Number(a.p_count);
      if (!Number.isInteger(n) || n < 1 || n > 5000) throw new DbError("22023", "invalid count");
      const row = change((db) => {
        const d = dataset(db);
        const start = d.next_number as number;
        d.next_number = start + n;
        return { start_number: start, name_prefix: d.name_prefix, number_pad: d.number_pad };
      });
      return reply(request, [row], 200);
    }
    case "storage_usage": {
      const db = getDb();
      return json({
        storageBytes: db.images.reduce((sum, i) => sum + Number(i.bytes ?? 0), 0),
        dbBytes: JSON.stringify(db).length,
        imageCount: db.images.length,
        boxCount: db.annotations.length,
      });
    }
    case "reset_dataset": {
      const paths = change((db) => {
        const d = dataset(db);
        if (!d.last_exported_at && !a.p_force) throw new DbError("P0001", "dataset has not been exported");
        const imgs = db.images.filter((i) => i.dataset_id === d.id);
        deleteRows(db, "images", imgs);
        if (a.p_delete_classes) deleteRows(db, "classes", db.classes.filter((c) => c.dataset_id === d.id));
        d.next_number = a.p_new_start ?? d.next_number;
        d.status = "active";
        return imgs.map((i) => i.storage_path);
      });
      return json(paths);
    }
  }
  return json({ code: "PGRST202", message: `No function ${name}` }, 404);
}

// ----------------------------------------------------------------- storage
const OBJECT = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/((?:thumbs\/)?[A-Za-z0-9_-]+\.(jpg|png|webp))$/i;
const MIME: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
const MAX_BYTES = 5 * 1024 * 1024; // same cap as the Supabase bucket

/** "<dataset id>/image_1.jpg" -> data/<dataset>/raw/image_1.jpg. Null for anything else. */
function objectFile(p: string): { file: string; mime: string } | null {
  const m = OBJECT.exec(p);
  return m ? { file: path.join(datasetDir(m[1]), "raw", m[2]), mime: MIME[m[3].toLowerCase()] } : null;
}

const storageError = (status: number, error: string, message: string) => json({ statusCode: String(status), error, message }, status);

async function save(request: Request, objectPath: string, upsert: boolean): Promise<Response> {
  const o = objectFile(objectPath);
  if (!o) return storageError(400, "InvalidKey", "Invalid file name");
  let bytes: Uint8Array;
  if ((request.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    const part = [...(await request.formData()).values()].find((v): v is File => typeof v !== "string");
    if (!part) return storageError(400, "InvalidRequest", "No file in the request");
    bytes = new Uint8Array(await part.arrayBuffer());
  } else {
    bytes = new Uint8Array(await request.arrayBuffer());
  }
  if (bytes.length > MAX_BYTES) return storageError(413, "EntityTooLarge", "The image is over 5 MB");
  if (!upsert && (await stat(o.file).catch(() => null))) return storageError(409, "Duplicate", "The file already exists");
  await mkdir(path.dirname(o.file), { recursive: true });
  await writeFile(`${o.file}.part`, bytes);
  await rename(`${o.file}.part`, o.file);
  return json({ Key: `images/${objectPath}`, Id: objectPath });
}

async function send(objectPath: string): Promise<Response> {
  const o = objectFile(objectPath);
  const bytes = o ? await readFile(o.file).catch(() => null) : null;
  if (!o || !bytes) return storageError(404, "not_found", "Object not found");
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": o.mime, "Cache-Control": "private, max-age=3600" } });
}

async function storage(request: Request, p: string): Promise<Response> {
  const method = request.method;
  let m: RegExpExecArray | null;
  if ((m = /^object\/upload\/sign\/images\/(.+)$/.exec(p))) {
    if (method === "POST") return json({ url: `/object/upload/sign/images/${m[1]}?token=local` });
    if (method === "PUT") return save(request, m[1], false);
  } else if (p === "object/sign/images" && method === "POST") {
    const { paths } = (await request.json()) as { paths: string[] };
    return json(
      await Promise.all(
        paths.map(async (x) => {
          const o = objectFile(x);
          const info = o ? await stat(o.file).catch(() => null) : null;
          return info
            ? { path: x, error: null, signedURL: `/object/sign/images/${x}?token=${Math.floor(info.mtimeMs)}` }
            : { path: x, error: "Either the object does not exist or you do not have access to it", signedURL: null };
        }),
      ),
    );
  } else if ((m = /^object\/sign\/images\/(.+)$/.exec(p)) && method === "GET") {
    return send(m[1]);
  } else if ((m = /^object\/list\/images$/.exec(p)) && method === "POST") {
    const { prefix, limit = 100, offset = 0 } = (await request.json()) as { prefix: string; limit?: number; offset?: number };
    const parts = /^([0-9a-f-]{36})(\/thumbs)?\/?$/i.exec(prefix);
    if (!parts) return json([]);
    const dir = path.join(datasetDir(parts[1]), "raw", parts[2] ? "thumbs" : "");
    const names = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((f) => f.isFile()).map((f) => f.name).sort();
    return json(names.slice(offset, offset + limit).map((name) => ({ name, id: `${prefix}/${name}` })));
  } else if (p === "object/images" && method === "DELETE") {
    const { prefixes } = (await request.json()) as { prefixes: string[] };
    const gone: Array<{ name: string }> = [];
    for (const x of prefixes) {
      const o = objectFile(x);
      if (!o || !(await stat(o.file).catch(() => null))) continue;
      await rm(o.file);
      gone.push({ name: x });
    }
    return json(gone);
  } else if ((m = /^object\/(?:authenticated\/)?images\/(.+)$/.exec(p))) {
    if (method === "GET") return send(m[1]);
    if (method === "POST" || method === "PUT") return save(request, m[1], request.headers.get("x-upsert") === "true");
  }
  return storageError(404, "not_found", "Local mode does not support this storage request");
}

// ------------------------------------------------------------------ router
export async function handleLocal(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const p = decodeURIComponent(url.pathname.slice(LOCAL_API_PATH.length + 1));
  try {
    let m: RegExpExecArray | null;
    if ((m = /^rest\/v1\/rpc\/(\w+)$/.exec(p))) return await rpc(request, m[1]);
    if ((m = /^rest\/v1\/(\w+)$/.exec(p))) return await tables(request, m[1], url.searchParams);
    if (p.startsWith("storage/v1/")) return await storage(request, p.slice("storage/v1/".length));
    if (p === "auth/v1/admin/users" && request.method === "GET") return json({ users: [LOCAL_USER], aud: "authenticated" });
    if (p.startsWith("auth/v1/")) return json({ code: "not_supported", msg: "Local mode has one user and no accounts" }, 400);
    return json({ message: "Not found" }, 404);
  } catch (e) {
    if (e instanceof DbError) return json({ code: e.code, message: e.message, details: null, hint: null }, e.status);
    console.error("[local mode]", e);
    return json({ code: "XX000", message: (e as Error).message, details: null, hint: null }, 500);
  }
}

/** `fetch` for server-side Supabase clients: answers in-process instead of over the network. */
export const localFetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
  handleLocal(new Request(input, init))) as typeof fetch;
