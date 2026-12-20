import "server-only";
import {
  change,
  getDb,
  IS_CLOUD_ISOLATED,
  isValidWorkspaceId,
  isWorkspaceWarm,
  runWithWorkspace,
  TABLES,
  type Db,
  type Row,
} from "./store";

export const WORKSPACE_COOKIE = "supabox_ws";
export const COLAB_SESSION_COOKIE = "supabox_colab";

export interface ColabCookiePayload {
  url: string;
  token: string;
}

/** Validates that a cookie URL is an HTTPS Cloudflare Tunnel (prevents SSRF on server-side Drive hydration). */
export function validateColabCookieOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.username || parsed.password) return null;
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    if (!host.endsWith(".trycloudflare.com") || host.length <= ".trycloudflare.com".length) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function parseColabCookie(raw: string | undefined | null): ColabCookiePayload | null {
  if (!raw) return null;
  try {
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    const parsed = JSON.parse(decoded) as Partial<ColabCookiePayload>;
    if (typeof parsed.url !== "string" || typeof parsed.token !== "string") return null;
    const origin = validateColabCookieOrigin(parsed.url);
    const token = parsed.token.trim();
    if (!origin || !token) return null;
    return { url: origin, token };
  } catch {
    return null;
  }
}

export function encodeColabCookie(payload: ColabCookiePayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function readCookieFromHeader(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

const g = globalThis as typeof globalThis & { __supaboxHydrating?: Map<string, Promise<void>> };
const hydrating = (g.__supaboxHydrating ??= new Map<string, Promise<void>>());

/**
 * On cold Vercel serverless invocations, hydrates this user's isolated workspace from THEIR
 * own Google Drive (`supabox.json`) using their own browser-only HttpOnly `supabox_colab` cookie.
 */
export async function ensureWorkspaceHydrated(
  workspaceId: string | null | undefined,
  colabCookieRaw: string | null | undefined,
): Promise<void> {
  if (!IS_CLOUD_ISOLATED || !isValidWorkspaceId(workspaceId)) return;
  if (isWorkspaceWarm(workspaceId)) return;
  const colab = parseColabCookie(colabCookieRaw);
  if (!colab) return;

  const existing = hydrating.get(workspaceId);
  if (existing) {
    await existing;
    return;
  }

  const job = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      const res = await fetch(`${colab.url}/process`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${colab.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "db_load" }),
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = (await res.json()) as { exists?: boolean; db?: Partial<Db> | null };
      if (!json.exists || !json.db || typeof json.db !== "object") {
        // Touch getDb() so the workspace is marked warm even if Drive is empty.
        runWithWorkspace(workspaceId, () => getDb());
        return;
      }
      const incoming = json.db;
      runWithWorkspace(workspaceId, () => {
        change((db) => {
          for (const t of TABLES) {
            if (t === "profiles") {
              if (Array.isArray(incoming.profiles) && incoming.profiles.length > 0) {
                db.profiles = incoming.profiles as Row[];
              }
              continue;
            }
            if (Array.isArray(incoming[t])) {
              db[t] = incoming[t] as Row[];
            }
          }
          if (incoming.folders && typeof incoming.folders === "object" && !Array.isArray(incoming.folders)) {
            db.folders = { ...(incoming.folders as Record<string, string>) };
          }
        });
      });
    } catch {
      // Tunnel may be offline; leave workspace empty cleanly.
    } finally {
      clearTimeout(timer);
      hydrating.delete(workspaceId);
    }
  })();

  hydrating.set(workspaceId, job);
  await job;
}

/** Runs an async handler inside the caller's isolated workspace (with optional cold-start Drive hydration). */
export async function runInRequestWorkspace<T>(
  request: Request,
  fn: () => Promise<T> | T,
): Promise<T> {
  const cookieHeader = request.headers.get("cookie");
  const wsId = readCookieFromHeader(cookieHeader, WORKSPACE_COOKIE);
  const colabRaw = readCookieFromHeader(cookieHeader, COLAB_SESSION_COOKIE);
  await ensureWorkspaceHydrated(wsId, colabRaw);
  return await runWithWorkspace(wsId, fn);
}
