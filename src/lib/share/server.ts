import "server-only";
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export type ShareRole = "tester" | "labeler";

export interface ShareAccountRow {
  id: string;
  dataset_id: string;
  username: string;
  password_hash: string;
  role: ShareRole;
  active: boolean;
  created_at: string;
}

export interface PublicShareAccount {
  id: string;
  datasetId: string;
  username: string;
  role: ShareRole;
  active: boolean;
  createdAt: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,78}[a-z0-9])?$/i;
const USERNAME_RE = /^[a-z0-9._-]{2,32}$/i;

export function isValidUuid(id: string | null | undefined): id is string {
  return typeof id === "string" && UUID_RE.test(id.trim());
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidUsername(raw: string): boolean {
  return USERNAME_RE.test(raw.trim());
}

/**
 * Strictly validates a Cloudflare Quick Tunnel subdomain slug (prevents SSRF).
 * Only returns `https://<slug>.trycloudflare.com` for clean alphanumeric-hyphen labels.
 */
export function tunnelOriginFromSlug(rawSlug: string | null | undefined): string | null {
  if (!rawSlug) return null;
  const slug = rawSlug.trim().toLowerCase();
  if (!SLUG_RE.test(slug)) return null;
  return `https://${slug}.trycloudflare.com`;
}

/** Extracts the subdomain slug from a `https://<slug>.trycloudflare.com` URL. */
export function slugFromTunnelUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    const suffix = ".trycloudflare.com";
    if (!host.endsWith(suffix)) return null;
    const slug = host.slice(0, -suffix.length);
    return SLUG_RE.test(slug) ? slug : null;
  } catch {
    return null;
  }
}

/**
 * Hashes a collaborator password using salted scrypt (`N=16384, r=8, p=1, dklen=32`),
 * formatted identically to what `colab_worker.py` verifies via `hashlib.scrypt`.
 */
export function hashSharePassword(password: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export function verifySharePassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  try {
    const salt = Buffer.from(parts[1], "hex");
    const expected = Buffer.from(parts[2], "hex");
    if (salt.length < 8 || expected.length !== 32) return false;
    const derived = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function toPublicShare(row: Record<string, unknown>): PublicShareAccount {
  return {
    id: String(row.id ?? ""),
    datasetId: String(row.dataset_id ?? ""),
    username: String(row.username ?? ""),
    role: row.role === "labeler" ? "labeler" : "tester",
    active: row.active !== false,
    createdAt: String(row.created_at ?? ""),
  };
}

// Localhost fallback signing key when testing /share without an active Cloudflare tunnel
const g = globalThis as typeof globalThis & {
  __supaboxShareFallbackKey?: string;
  __supaboxShareRateBuckets?: Map<string, number[]>;
};

function getLocalSigningKey(): string {
  if (process.env.SUPABOX_SHARE_SECRET?.trim()) {
    return process.env.SUPABOX_SHARE_SECRET.trim();
  }
  return (g.__supaboxShareFallbackKey ??= randomBytes(32).toString("hex"));
}

export function signLocalGuestToken(payload: { sub: string; u: string; d: string; r: ShareRole; exp: number }): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", getLocalSigningKey()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyLocalGuestToken(token: string): { sub: string; u: string; d: string; r: ShareRole; exp: number } | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = createHmac("sha256", getLocalSigningKey()).update(body).digest();
  try {
    const actual = Buffer.from(sig, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as {
      sub?: unknown;
      u?: unknown;
      d?: unknown;
      r?: unknown;
      exp?: unknown;
    };
    if (
      typeof parsed.sub !== "string" ||
      typeof parsed.u !== "string" ||
      typeof parsed.d !== "string" ||
      (parsed.r !== "tester" && parsed.r !== "labeler") ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }
    if (Date.now() / 1000 > parsed.exp) return null;
    return { sub: parsed.sub, u: parsed.u, d: parsed.d, r: parsed.r, exp: parsed.exp };
  } catch {
    return null;
  }
}

export function getClientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "";
  if (fwd) return fwd.split(",")[0].trim().slice(0, 64);
  return "local";
}

export function isSameOriginRequest(req: Request): boolean {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "";
  const bareHost = host.split(",")[0].trim().replace(/:\d+$/, "").toLowerCase();
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      return new URL(origin).hostname.toLowerCase() === bareHost;
    } catch {
      return false;
    }
  }
  const referer = req.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).hostname.toLowerCase() === bareHost;
    } catch {
      return false;
    }
  }
  return bareHost === "localhost" || bareHost === "127.0.0.1" || bareHost === "";
}

/**
 * Sliding-window rate limiter on the Next.js server layer (blocks spam before reaching Colab).
 * Returns `{ allowed: true }` or `{ allowed: false, retryAfterSec }`.
 */
export function checkServerRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): { allowed: true } | { allowed: false; retryAfterSec: number } {
  const buckets = (g.__supaboxShareRateBuckets ??= new Map<string, number[]>());
  const now = Date.now();
  const cutoff = now - windowMs;
  const hits = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);
  if (hits.length >= limit) {
    const retryAfterSec = Math.max(1, Math.ceil((hits[0] + windowMs - now) / 1000));
    buckets.set(key, hits);
    return { allowed: false, retryAfterSec };
  }
  hits.push(now);
  buckets.set(key, hits);
  if (buckets.size > 3000) {
    for (const [k, v] of buckets) {
      if (v.length === 0 || v[v.length - 1] <= cutoff) buckets.delete(k);
      if (buckets.size <= 2000) break;
    }
  }
  return { allowed: true };
}

export function readBearerToken(req: Request): string | null {
  const auth = req.headers.get("authorization") || "";
  if (!auth.toLowerCase().startsWith("bearer ")) return null;
  const token = auth.slice(7).trim();
  return token.length > 0 ? token : null;
}

export async function forwardUpstreamError(res: Response): Promise<Response> {
  const text = await res.text().catch(() => "");
  let message = `Worker returned HTTP ${res.status}`;
  if (text) {
    try {
      const json = JSON.parse(text) as { detail?: string; error?: string; message?: string };
      message = json.detail || json.error || json.message || message;
    } catch {
      message = text.slice(0, 200);
    }
  }
  const headers: Record<string, string> = {};
  const retryAfter = res.headers.get("retry-after");
  if (retryAfter) headers["Retry-After"] = retryAfter;
  return Response.json({ error: message }, { status: res.status, headers });
}
