import { NextResponse } from "next/server";
import {
  checkServerRateLimit,
  forwardUpstreamError,
  getClientIp,
  isValidUuid,
  readBearerToken,
  tunnelOriginFromSlug,
} from "@/lib/share/server";

const SAFE_REL_PATH_RE = /^[0-9a-f-]{36}\/(?:_thumbs\/)?[A-Za-z0-9._-]+$/i;

/**
 * GET /api/share/file?w=<slug>&datasetId=<uuid>&path=<datasetId/name.jpg>
 * Streams a dataset image or thumbnail strictly confined to this dataset (Labelers only).
 */
export async function GET(request: Request) {
  const rl = checkServerRateLimit(`share-file:${getClientIp(request)}`, 240, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many image requests. Wait briefly." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  const token = readBearerToken(request);
  if (!token) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }

  const url = new URL(request.url);
  const datasetId = (url.searchParams.get("datasetId") ?? "").toLowerCase();
  const slug = url.searchParams.get("w") ?? "";
  const relPath = (url.searchParams.get("path") ?? "").trim().replace(/^\/+/, "");

  if (!isValidUuid(datasetId)) {
    return NextResponse.json({ error: "Invalid dataset ID" }, { status: 400 });
  }
  const origin = tunnelOriginFromSlug(slug);
  if (!origin) {
    return NextResponse.json({ error: "Invalid share link" }, { status: 400 });
  }
  if (!SAFE_REL_PATH_RE.test(relPath) || !relPath.toLowerCase().startsWith(`${datasetId}/`) || relPath.includes("..")) {
    return NextResponse.json({ error: "Invalid file path" }, { status: 400 });
  }

  const encodedPath = relPath.split("/").map(encodeURIComponent).join("/");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const upstream = await fetch(`${origin}/share/${datasetId}/file/${encodedPath}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
      cache: "no-store",
    });
    if (!upstream.ok) return await forwardUpstreamError(upstream);

    const headers = new Headers({
      "Content-Type": upstream.headers.get("content-type") || "image/jpeg",
      "Cache-Control": "private, max-age=300",
    });
    const len = upstream.headers.get("content-length");
    if (len) headers.set("Content-Length", len);
    return new NextResponse(upstream.body, { status: 200, headers });
  } catch (e) {
    const isTimeout = (e as Error)?.name === "AbortError";
    return NextResponse.json(
      { error: isTimeout ? "Image fetch timed out." : "Owner's Colab worker is offline." },
      { status: isTimeout ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
