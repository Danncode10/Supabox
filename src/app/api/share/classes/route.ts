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
 * POST /api/share/classes
 * Adds a new class to the shared dataset (Labelers only, rate-limited).
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const ip = getClientIp(request);
  const rl = checkServerRateLimit(`share-classes:${ip}`, 15, 10 * 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `Too many classes added. Try again in ${rl.retryAfterSec}s.` },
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
    name?: unknown;
    color?: unknown;
  } | null;

  const slug = typeof body?.slug === "string" ? body.slug : "";
  const datasetId = typeof body?.datasetId === "string" ? body.datasetId.toLowerCase() : "";
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const color = typeof body?.color === "string" ? body.color.trim() : "#ff5a5f";

  if (!isValidUuid(datasetId)) {
    return NextResponse.json({ error: "Invalid dataset ID" }, { status: 400 });
  }
  const origin = tunnelOriginFromSlug(slug);
  if (!origin) {
    return NextResponse.json({ error: "Invalid share link" }, { status: 400 });
  }
  if (!name || name.length > 64) {
    return NextResponse.json({ error: "Class name must be 1–64 characters." }, { status: 422 });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const upstream = await fetch(`${origin}/share/${datasetId}/classes`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-Forwarded-For": ip,
      },
      body: JSON.stringify({ name, color }),
      signal: controller.signal,
      cache: "no-store",
    });
    if (!upstream.ok) return await forwardUpstreamError(upstream);
    const data = await upstream.json();
    return NextResponse.json(data, { status: 201 });
  } catch (e) {
    const isTimeout = (e as Error)?.name === "AbortError";
    return NextResponse.json(
      { error: isTimeout ? "Request timed out." : "Owner's Colab worker is offline." },
      { status: isTimeout ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
