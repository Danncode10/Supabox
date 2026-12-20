import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { LOCAL_MODE } from "@/lib/local/mode";
import { evictWorkspace, isValidWorkspaceId } from "@/lib/local/store";
import {
  COLAB_SESSION_COOKIE,
  encodeColabCookie,
  readCookieFromHeader,
  validateColabCookieOrigin,
  WORKSPACE_COOKIE,
} from "@/lib/local/workspace";

function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const reqHost = (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "").split(",")[0].trim();
  try {
    return !reqHost || new URL(origin).host === reqHost;
  } catch {
    return false;
  }
}

const isProd = process.env.NODE_ENV === "production";

/**
 * POST /api/colab-session -> stores the caller's own Colab Worker URL & Bearer token in a
 * browser-only HttpOnly SameSite=Lax cookie so Vercel cold starts can hydrate THEIR Google Drive
 * index without storing credentials on the server or sharing data with other users.
 */
export async function POST(request: Request) {
  if (!LOCAL_MODE) {
    return NextResponse.json({ ok: true });
  }
  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: "Cross-origin request blocked" }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as { url?: unknown; token?: unknown } | null;
  const rawUrl = typeof body?.url === "string" ? body.url.trim() : "";
  const token = typeof body?.token === "string" ? body.token.trim() : "";

  const existingWs = readCookieFromHeader(request.headers.get("cookie"), WORKSPACE_COOKIE);
  const wsId = isValidWorkspaceId(existingWs) ? existingWs : randomUUID();

  const res = NextResponse.json({ ok: true });
  res.cookies.set(WORKSPACE_COOKIE, wsId, {
    httpOnly: true,
    sameSite: "lax",
    secure: isProd,
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });

  const validOrigin = validateColabCookieOrigin(rawUrl);
  if (validOrigin && token) {
    res.cookies.set(COLAB_SESSION_COOKIE, encodeColabCookie({ url: validOrigin, token }), {
      httpOnly: true,
      sameSite: "lax",
      secure: isProd,
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
    });
  } else {
    res.cookies.delete(COLAB_SESSION_COOKIE);
  }
  return res;
}

/**
 * DELETE /api/colab-session -> clears the caller's HttpOnly Colab session cookie and evicts
 * their ephemeral serverless workspace cache.
 */
export async function DELETE(request: Request) {
  if (!LOCAL_MODE) {
    return NextResponse.json({ ok: true });
  }
  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: "Cross-origin request blocked" }, { status: 403 });
  }

  const existingWs = readCookieFromHeader(request.headers.get("cookie"), WORKSPACE_COOKIE);
  if (isValidWorkspaceId(existingWs)) {
    evictWorkspace(existingWs);
  }

  const res = NextResponse.json({ ok: true });
  res.cookies.delete(COLAB_SESSION_COOKIE);
  return res;
}
