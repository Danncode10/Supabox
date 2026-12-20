import { NextResponse } from "next/server";
import {
  checkServerRateLimit,
  forwardUpstreamError,
  getClientIp,
  isSameOriginRequest,
  isValidUuid,
  readBearerToken,
  tunnelOriginFromSlug,
} from "@/lib/share/server";

/**
 * POST /api/share/model
 * Same-origin HTTP Range streaming proxy for downloading a shared dataset's `best.onnx`
 * using the guest's scoped Bearer token (no master Colab token exposed).
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const rl = checkServerRateLimit(`share-model:${getClientIp(request)}`, 90, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Download rate limit reached. Wait a moment and retry." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  const token = readBearerToken(request);
  if (!token) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as {
    slug?: unknown;
    datasetId?: unknown;
    range?: unknown;
  } | null;

  const slug = typeof body?.slug === "string" ? body.slug : "";
  const datasetId = typeof body?.datasetId === "string" ? body.datasetId : "";
  const range =
    typeof body?.range === "string" && /^bytes=\d+-\d+$/.test(body.range.trim()) ? body.range.trim() : null;

  if (!isValidUuid(datasetId)) {
    return NextResponse.json({ error: "Invalid dataset ID" }, { status: 400 });
  }
  const origin = tunnelOriginFromSlug(slug);
  if (!origin) {
    return NextResponse.json({ error: "Invalid share link" }, { status: 400 });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  try {
    const reqHeaders: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (range) reqHeaders.Range = range;

    const upstream = await fetch(`${origin}/share/${datasetId.toLowerCase()}/model`, {
      method: "GET",
      headers: reqHeaders,
      signal: controller.signal,
      cache: "no-store",
    });
    if (!upstream.ok && upstream.status !== 206) {
      return await forwardUpstreamError(upstream);
    }

    const headers = new Headers({
      "Content-Type": "application/octet-stream",
      "Cache-Control": "no-store",
    });
    for (const h of ["content-length", "content-range", "accept-ranges"]) {
      const v = upstream.headers.get(h);
      if (v) headers.set(h, v);
    }
    return new NextResponse(upstream.body, { status: upstream.status, headers });
  } catch (e) {
    const isTimeout = (e as Error)?.name === "AbortError";
    return NextResponse.json(
      { error: isTimeout ? "Timed out downloading model." : "Owner's Colab worker is offline." },
      { status: isTimeout ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
