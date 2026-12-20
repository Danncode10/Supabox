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
 * POST /api/share/annotations
 * Saves bounding boxes and/or image status for a shared dataset (Labelers only, rate-limited).
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const ip = getClientIp(request);
  const rl = checkServerRateLimit(`share-annotations:${ip}`, 120, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `Too many rapid saves. Wait ${rl.retryAfterSec}s.` },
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
    imageId?: unknown;
    boxes?: unknown;
    status?: unknown;
  } | null;

  const slug = typeof body?.slug === "string" ? body.slug : "";
  const datasetId = typeof body?.datasetId === "string" ? body.datasetId.toLowerCase() : "";
  const imageId = typeof body?.imageId === "string" ? body.imageId : "";

  if (!isValidUuid(datasetId) || !isValidUuid(imageId)) {
    return NextResponse.json({ error: "Valid datasetId and imageId are required." }, { status: 400 });
  }
  const origin = tunnelOriginFromSlug(slug);
  if (!origin) {
    return NextResponse.json({ error: "Invalid share link" }, { status: 400 });
  }

  const payload: Record<string, unknown> = { image_id: imageId };
  if (body?.boxes !== undefined) payload.boxes = body.boxes;
  if (body?.status !== undefined) payload.status = body.status;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const upstream = await fetch(`${origin}/share/${datasetId}/annotations`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-Forwarded-For": ip,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
      cache: "no-store",
    });
    if (!upstream.ok) return await forwardUpstreamError(upstream);
    const data = await upstream.json();
    return NextResponse.json(data, { status: 200 });
  } catch (e) {
    const isTimeout = (e as Error)?.name === "AbortError";
    return NextResponse.json(
      { error: isTimeout ? "Save timed out." : "Owner's Colab worker is offline." },
      { status: isTimeout ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
