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

const MAX_UPLOAD_BYTES = 12 * 1024 * 1024; // 12 MB compressed JPEG cap

/**
 * POST /api/share/upload?w=<slug>&datasetId=<uuid>
 * Uploads a labeler's image + optional thumbnail directly to the owner's Google Drive
 * via their Colab Worker (strictly rate-limited against spam).
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const ip = getClientIp(request);
  const rl = checkServerRateLimit(`share-upload:${ip}`, 30, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `Upload rate limit reached (30/min). Try again in ${rl.retryAfterSec}s.` },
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
  if (!isValidUuid(datasetId)) {
    return NextResponse.json({ error: "Invalid dataset ID" }, { status: 400 });
  }
  const origin = tunnelOriginFromSlug(slug);
  if (!origin) {
    return NextResponse.json({ error: "Invalid share link" }, { status: 400 });
  }

  let incoming: FormData;
  try {
    incoming = await request.formData();
  } catch {
    return NextResponse.json({ error: "Invalid multipart form data" }, { status: 400 });
  }

  const file = incoming.get("file");
  if (!(file instanceof Blob) || file.size === 0) {
    return NextResponse.json({ error: "Image file is required" }, { status: 422 });
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: "Image exceeds 12 MB limit" }, { status: 413 });
  }

  const outForm = new FormData();
  outForm.set("file", file, "image.jpg");
  const thumb = incoming.get("thumb");
  if (thumb instanceof Blob && thumb.size > 0 && thumb.size <= 2 * 1024 * 1024) {
    outForm.set("thumb", thumb, "thumb.jpg");
  }
  const width = String(incoming.get("width") ?? "1");
  const height = String(incoming.get("height") ?? "1");
  outForm.set("width", width);
  outForm.set("height", height);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const upstream = await fetch(`${origin}/share/${datasetId}/upload`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Forwarded-For": ip,
      },
      body: outForm,
      signal: controller.signal,
      cache: "no-store",
    });
    if (!upstream.ok) return await forwardUpstreamError(upstream);
    const data = await upstream.json();
    return NextResponse.json(data, { status: 201 });
  } catch (e) {
    const isTimeout = (e as Error)?.name === "AbortError";
    return NextResponse.json(
      { error: isTimeout ? "Upload timed out." : "Owner's Colab worker is offline." },
      { status: isTimeout ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
