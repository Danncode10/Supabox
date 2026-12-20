import { NextResponse } from "next/server";

const MODEL_PATH_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/best\.onnx$/i;

function isSameOrigin(req: Request): boolean {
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
  return bareHost === "localhost" || bareHost === "127.0.0.1";
}

function validateTunnelOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.username || parsed.password) return null;
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    // Strictly allow Cloudflare Quick Tunnel hostnames only (prevents SSRF to private/metadata IPs).
    if (!host.endsWith(".trycloudflare.com") || host.length <= ".trycloudflare.com".length) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Same-origin streaming fallback for downloading a trained `best.onnx` model from the user's
 * Cloudflare-tunneled Colab Worker when browser/iframe CORS or HTTP/2 streaming stalls.
 */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let body: { colabUrl?: unknown; token?: unknown; path?: unknown; range?: unknown };
  try {
    body = (await request.json()) as { colabUrl?: unknown; token?: unknown; path?: unknown; range?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const origin = typeof body.colabUrl === "string" ? validateTunnelOrigin(body.colabUrl) : null;
  const token = typeof body.token === "string" ? body.token.trim() : "";
  const relPath = typeof body.path === "string" ? body.path.trim().replace(/^\/+/, "") : "";
  const range =
    typeof body.range === "string" && /^bytes=\d+-\d+$/.test(body.range.trim())
      ? body.range.trim()
      : null;

  if (!origin) {
    return NextResponse.json({ error: "Only https://*.trycloudflare.com Colab URLs are supported." }, { status: 400 });
  }
  if (!token) {
    return NextResponse.json({ error: "API token is required." }, { status: 401 });
  }
  if (!MODEL_PATH_RE.test(relPath)) {
    return NextResponse.json({ error: "Invalid model path." }, { status: 400 });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  try {
    const reqHeaders: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (range) reqHeaders.Range = range;

    const upstream = await fetch(`${origin}/files/models/${relPath}`, {
      method: "GET",
      headers: reqHeaders,
      signal: controller.signal,
      cache: "no-store",
    });

    if (!upstream.ok && upstream.status !== 206) {
      const detail = await upstream.text().catch(() => "");
      return NextResponse.json(
        { error: detail.slice(0, 200) || `Colab Worker returned HTTP ${upstream.status}` },
        { status: upstream.status },
      );
    }

    const headers = new Headers({
      "Content-Type": "application/octet-stream",
      "Cache-Control": "no-store",
    });
    const len = upstream.headers.get("content-length");
    if (len) headers.set("Content-Length", len);
    const contentRange = upstream.headers.get("content-range");
    if (contentRange) headers.set("Content-Range", contentRange);
    const acceptRanges = upstream.headers.get("accept-ranges");
    if (acceptRanges) headers.set("Accept-Ranges", acceptRanges);

    return new NextResponse(upstream.body, { status: upstream.status, headers });
  } catch (e) {
    const isTimeout = (e as Error)?.name === "AbortError";
    return NextResponse.json(
      { error: isTimeout ? "Timed out fetching best.onnx from Colab Worker." : "Could not reach Colab Worker." },
      { status: isTimeout ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
