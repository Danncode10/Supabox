import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { change, getDb } from "@/lib/local/store";
import { runInRequestWorkspace } from "@/lib/local/workspace";
import {
  checkServerRateLimit,
  getClientIp,
  hashSharePassword,
  isSameOriginRequest,
  isValidUsername,
  isValidUuid,
  normalizeUsername,
  toPublicShare,
  type ShareRole,
} from "@/lib/share/server";

const MAX_SHARES_PER_DATASET = 50;

function parseRole(raw: unknown): ShareRole | null {
  return raw === "tester" || raw === "labeler" ? raw : null;
}

/** GET /api/datasets/[id]/shares -> lists collaborator accounts for a single dataset (no password hashes). */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { id } = await ctx.params;
  if (!isValidUuid(id)) {
    return NextResponse.json({ error: "Invalid dataset ID" }, { status: 400 });
  }
  const dsId = id.toLowerCase();

  return runInRequestWorkspace(request, () => {
    const db = getDb();
    const exists = db.datasets.some((d) => String(d.id).toLowerCase() === dsId);
    if (!exists) {
      return NextResponse.json({ error: "Dataset not found" }, { status: 404 });
    }
    const shares = db.dataset_shares
      .filter((s) => String(s.dataset_id).toLowerCase() === dsId)
      .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))
      .map(toPublicShare);
    return NextResponse.json({ data: shares, error: null });
  });
}

/** POST /api/datasets/[id]/shares -> creates a dataset-scoped collaborator with salted scrypt password hash. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const rl = checkServerRateLimit(`owner-share-write:${getClientIp(request)}`, 30, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  const { id } = await ctx.params;
  if (!isValidUuid(id)) {
    return NextResponse.json({ error: "Invalid dataset ID" }, { status: 400 });
  }
  const dsId = id.toLowerCase();

  const body = (await request.json().catch(() => null)) as {
    username?: unknown;
    password?: unknown;
    role?: unknown;
  } | null;
  if (!body) {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const rawUsername = typeof body.username === "string" ? body.username : "";
  const username = normalizeUsername(rawUsername);
  const password = typeof body.password === "string" ? body.password : "";
  const role = parseRole(body.role);

  if (!isValidUsername(username)) {
    return NextResponse.json(
      { error: "Username must be 2–32 characters (letters, numbers, dots, underscores, or hyphens)." },
      { status: 422 },
    );
  }
  if (password.length < 6 || password.length > 128) {
    return NextResponse.json({ error: "Password must be between 6 and 128 characters." }, { status: 422 });
  }
  if (!role) {
    return NextResponse.json({ error: "Role must be tester or labeler." }, { status: 422 });
  }

  const passwordHash = hashSharePassword(password);

  return runInRequestWorkspace(request, () => {
    const db = getDb();
    if (!db.datasets.some((d) => String(d.id).toLowerCase() === dsId)) {
      return NextResponse.json({ error: "Dataset not found" }, { status: 404 });
    }
    const existingForDs = db.dataset_shares.filter((s) => String(s.dataset_id).toLowerCase() === dsId);
    if (existingForDs.length >= MAX_SHARES_PER_DATASET) {
      return NextResponse.json(
        { error: `Limit of ${MAX_SHARES_PER_DATASET} shared users per dataset reached.` },
        { status: 422 },
      );
    }
    if (existingForDs.some((s) => normalizeUsername(String(s.username ?? "")) === username)) {
      return NextResponse.json({ error: `Username "${username}" already exists for this dataset.` }, { status: 409 });
    }

    const row = change((next) => {
      const created = {
        id: randomUUID(),
        dataset_id: dsId,
        username,
        password_hash: passwordHash,
        role,
        active: true,
        created_at: new Date().toISOString(),
      };
      next.dataset_shares.push(created);
      return created;
    });

    return NextResponse.json({ data: toPublicShare(row), error: null }, { status: 201 });
  });
}

/** PATCH /api/datasets/[id]/shares -> toggle active, change role, or reset password for a collaborator. */
export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { id } = await ctx.params;
  if (!isValidUuid(id)) {
    return NextResponse.json({ error: "Invalid dataset ID" }, { status: 400 });
  }
  const dsId = id.toLowerCase();

  const body = (await request.json().catch(() => null)) as {
    shareId?: unknown;
    active?: unknown;
    role?: unknown;
    password?: unknown;
  } | null;
  if (!body || !isValidUuid(typeof body.shareId === "string" ? body.shareId : "")) {
    return NextResponse.json({ error: "Valid shareId is required" }, { status: 422 });
  }
  const shareId = String(body.shareId);

  let nextHash: string | null = null;
  if (typeof body.password === "string" && body.password.length > 0) {
    if (body.password.length < 6 || body.password.length > 128) {
      return NextResponse.json({ error: "New password must be 6–128 characters." }, { status: 422 });
    }
    nextHash = hashSharePassword(body.password);
  }

  let nextRole: ShareRole | null = null;
  if (body.role !== undefined) {
    nextRole = parseRole(body.role);
    if (!nextRole) {
      return NextResponse.json({ error: "Role must be tester or labeler." }, { status: 422 });
    }
  }

  const nextActive = typeof body.active === "boolean" ? body.active : null;

  return runInRequestWorkspace(request, () => {
    const updated = change((db) => {
      const target = db.dataset_shares.find(
        (s) => String(s.id) === shareId && String(s.dataset_id).toLowerCase() === dsId,
      );
      if (!target) return null;
      if (nextActive !== null) target.active = nextActive;
      if (nextRole !== null) target.role = nextRole;
      if (nextHash !== null) target.password_hash = nextHash;
      return target;
    });
    if (!updated) {
      return NextResponse.json({ error: "Shared user not found" }, { status: 404 });
    }
    return NextResponse.json({ data: toPublicShare(updated), error: null });
  });
}

/** DELETE /api/datasets/[id]/shares -> removes a collaborator account from this dataset. */
export async function DELETE(request: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { id } = await ctx.params;
  if (!isValidUuid(id)) {
    return NextResponse.json({ error: "Invalid dataset ID" }, { status: 400 });
  }
  const dsId = id.toLowerCase();

  const body = (await request.json().catch(() => null)) as { shareId?: unknown } | null;
  const shareId = typeof body?.shareId === "string" ? body.shareId : "";
  if (!isValidUuid(shareId)) {
    return NextResponse.json({ error: "Valid shareId is required" }, { status: 422 });
  }

  return runInRequestWorkspace(request, () => {
    const removed = change((db) => {
      const before = db.dataset_shares.length;
      db.dataset_shares = db.dataset_shares.filter(
        (s) => !(String(s.id) === shareId && String(s.dataset_id).toLowerCase() === dsId),
      );
      return before - db.dataset_shares.length;
    });
    if (removed === 0) {
      return NextResponse.json({ error: "Shared user not found" }, { status: 404 });
    }
    return NextResponse.json({ data: { removed }, error: null });
  });
}
