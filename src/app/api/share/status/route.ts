import { NextResponse } from "next/server";
import { checkServerRateLimit, getClientIp, isValidUuid, tunnelOriginFromSlug } from "@/lib/share/server";

/**
 * GET /api/share/status?w=<slug>&datasetId=<uuid>
 * Checks if the dataset owner's Google Colab Worker tunnel is online, its GPU,
 * and whether it runs the updated Share API (`share_api: true`).
 */
export async function GET(request: Request) {
  const rl = checkServerRateLimit(`share-status:${getClientIp(request)}`, 40, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many status checks. Please wait a moment." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  const url = new URL(request.url);
  const datasetId = url.searchParams.get("datasetId") ?? "";
  const slug = url.searchParams.get("w") ?? "";
  if (!isValidUuid(datasetId)) {
    return NextResponse.json({ error: "Invalid dataset link." }, { status: 400 });
  }

  const origin = tunnelOriginFromSlug(slug);
  if (!origin) {
    return NextResponse.json({
      online: false,
      missingLink: true,
      shareSupported: false,
      gpu: null,
      driveMounted: false,
      reason: "This share link is missing the owner's Colab worker code. Ask the dataset owner to copy a fresh Share link.",
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const upstream = await fetch(`${origin}/health`, {
      method: "GET",
      signal: controller.signal,
      cache: "no-store",
    });
    if (!upstream.ok) {
      return NextResponse.json({
        online: false,
        shareSupported: false,
        gpu: null,
        driveMounted: false,
        reason: "The owner's Google Colab worker is currently offline.",
      });
    }
    const json = (await upstream.json().catch(() => null)) as {
      status?: string;
      gpu?: string;
      cuda_available?: boolean;
      drive_mounted?: boolean;
      share_api?: boolean;
    } | null;

    return NextResponse.json({
      online: json?.status === "ok",
      shareSupported: json?.share_api === true,
      gpu: json?.gpu ?? null,
      cudaAvailable: json?.cuda_available === true,
      driveMounted: json?.drive_mounted === true,
    });
  } catch {
    return NextResponse.json({
      online: false,
      shareSupported: false,
      gpu: null,
      driveMounted: false,
      reason: "The owner's Google Colab worker is currently turned off or its link expired.",
    });
  } finally {
    clearTimeout(timer);
  }
}
