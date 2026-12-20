import { NextResponse } from "next/server";
import {
  checkServerRateLimit,
  forwardUpstreamError,
  getClientIp,
  isSameOriginRequest,
  isValidUuid,
  tunnelOriginFromSlug,
} from "@/lib/share/server";

/**
 * POST /api/share/login
 * Authenticates an invited Tester or Labeler against the owner's Colab Worker
 * using their dataset-scoped username and password (no master API token exposed).
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const ip = getClientIp(request);
  const ipLimit = checkServerRateLimit(`share-login-ip:${ip}`, 15, 60_000);
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { error: `Too many sign-in attempts. Wait ${ipLimit.retryAfterSec}s and try again.` },
      { status: 429, headers: { "Retry-After": String(ipLimit.retryAfterSec) } },
    );
  }

  const body = (await request.json().catch(() => null)) as {
    slug?: unknown;
    datasetId?: unknown;
    username?: unknown;
    password?: unknown;
  } | null;

  const slug = typeof body?.slug === "string" ? body.slug : "";
  const datasetId = typeof body?.datasetId === "string" ? body.datasetId : "";
  const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!isValidUuid(datasetId)) {
    return NextResponse.json({ error: "Invalid dataset link." }, { status: 400 });
  }
  const origin = tunnelOriginFromSlug(slug);
  if (!origin) {
    return NextResponse.json(
      { error: "Share link is missing a valid Colab worker code. Ask the owner for a fresh link." },
      { status: 400 },
    );
  }
  if (!username || !password) {
    return NextResponse.json({ error: "Username and password are required." }, { status: 422 });
  }

  const accountLimit = checkServerRateLimit(`share-login-acct:${ip}:${datasetId.toLowerCase()}:${username}`, 8, 5 * 60_000);
  if (!accountLimit.allowed) {
    return NextResponse.json(
      { error: `Too many sign-in attempts for this account. Try again in ${accountLimit.retryAfterSec}s.` },
      { status: 429, headers: { "Retry-After": String(accountLimit.retryAfterSec) } },
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const upstream = await fetch(`${origin}/share/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": ip,
      },
      body: JSON.stringify({
        dataset_id: datasetId.toLowerCase(),
        username,
        password,
      }),
      signal: controller.signal,
      cache: "no-store",
    });

    if (upstream.status === 404) {
      return NextResponse.json(
        {
          error:
            "The owner's Colab notebook is running an older worker version. Ask the owner to re-download colab_worker.ipynb and restart Colab.",
        },
        { status: 503 },
      );
    }
    if (!upstream.ok) {
      return await forwardUpstreamError(upstream);
    }

    const data = await upstream.json();
    return NextResponse.json(data, { status: 200 });
  } catch (e) {
    const isTimeout = (e as Error)?.name === "AbortError";
    return NextResponse.json(
      {
        error: isTimeout
          ? "Timed out connecting to the owner's Colab worker."
          : "The owner's Google Colab worker is offline. Ask them to start Colab and try again.",
      },
      { status: isTimeout ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
