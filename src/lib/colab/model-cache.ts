"use client";

const MODEL_CACHE_NAME = "supabox-onnx-models-v1";
const CHUNK_BYTES = 1024 * 1024; // 1 MB chunks keep Cloudflare Quick Tunnels fast and smooth
const PARALLEL_CHUNKS = 4; // 4 concurrent Range requests dramatically cut total download time

function cacheUrlForKey(cacheKey: string): string {
  return `https://supabox-cache.local/models/${encodeURIComponent(cacheKey)}`;
}

export async function readCachedModel(cacheKey: string, expectedBytes?: number): Promise<ArrayBuffer | null> {
  if (typeof window === "undefined" || !("caches" in window) || !cacheKey) return null;
  try {
    const cache = await caches.open(MODEL_CACHE_NAME);
    const match = await cache.match(cacheUrlForKey(cacheKey));
    if (!match) return null;
    const buf = await match.arrayBuffer();
    if (buf.byteLength === 0) return null;
    if (expectedBytes && expectedBytes > 0 && buf.byteLength !== expectedBytes) return null;
    return buf;
  } catch {
    return null;
  }
}

export async function writeCachedModel(cacheKey: string, buf: ArrayBuffer): Promise<void> {
  if (typeof window === "undefined" || !("caches" in window) || !cacheKey || buf.byteLength === 0) return;
  try {
    const cache = await caches.open(MODEL_CACHE_NAME);
    const copy = buf.slice(0);
    await cache.put(
      cacheUrlForKey(cacheKey),
      new Response(copy, {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(copy.byteLength),
        },
      }),
    );
  } catch {
    /* ignore quota/storage errors in private browsing */
  }
}

export function assertValidOnnxBytes(buf: ArrayBuffer, expectedBytes?: number): ArrayBuffer {
  if (buf.byteLength === 0) {
    throw new Error("Downloaded best.onnx was empty (0 bytes).");
  }
  const head = new Uint8Array(buf, 0, Math.min(64, buf.byteLength));
  const firstNonSpace = head.find((b) => b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d);
  if (firstNonSpace === 0x3c /* '<' */ || firstNonSpace === 0x7b /* '{' */) {
    const preview = new TextDecoder().decode(head).replace(/\s+/g, " ").trim();
    throw new Error(`Expected ONNX binary but received text response: ${preview}`);
  }
  if (expectedBytes && expectedBytes > 0 && buf.byteLength !== expectedBytes) {
    throw new Error(
      `Incomplete model download: got ${(buf.byteLength / (1024 * 1024)).toFixed(2)} MB of ${(expectedBytes / (1024 * 1024)).toFixed(2)} MB.`,
    );
  }
  return buf;
}

async function readStreamWithCallback(
  res: Response,
  stallTimeoutMs: number,
  onDelta: (deltaBytes: number) => void,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  if (!res.body) {
    const buf = await res.arrayBuffer();
    onDelta(buf.byteLength);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    if (signal?.aborted) {
      await reader.cancel().catch(() => {});
      throw new Error("Download cancelled.");
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const next = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void reader.cancel().catch(() => {});
          reject(new Error(`Download stalled for ${Math.round(stallTimeoutMs / 1000)}s.`));
        }, stallTimeoutMs);
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });

    if (next.done) break;
    if (next.value) {
      chunks.push(next.value);
      total += next.value.byteLength;
      onDelta(next.value.byteLength);
    }
  }

  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out.buffer;
}

async function parseErrText(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  if (!text) return `Server returned HTTP ${res.status}`;
  try {
    const json = JSON.parse(text) as { error?: string; detail?: string; message?: string };
    return json.error || json.detail || json.message || `Server returned HTTP ${res.status}`;
  } catch {
    return text.slice(0, 200);
  }
}

export interface FastModelProgress {
  loaded: number;
  total: number;
  mbps: number;
  viaRelay: boolean;
  fromCache?: boolean;
}

/**
 * Downloads `best.onnx` as fast as possible:
 * 1. Instant hit from browser Cache API (unless `bypassCache` is true).
 * 2. Parallel 1 MB HTTP Range chunks (4 concurrent streams) directly to Colab first (single hop),
 *    with automatic seamless per-chunk fallback to the same-origin relay if direct CORS fails.
 * 3. Smooth byte-level progress + live MB/s speed updates.
 */
export async function downloadModelParallel(opts: {
  cacheKey?: string;
  bypassCache?: boolean;
  expectedBytes: number;
  directUrl?: string;
  directToken?: string;
  fetchRelay: (range: string | null, signal?: AbortSignal) => Promise<Response>;
  onProgress?: (p: FastModelProgress) => void;
  signal?: AbortSignal;
}): Promise<{ buffer: ArrayBuffer; fromCache: boolean }> {
  const { cacheKey, bypassCache, expectedBytes, directUrl, directToken, fetchRelay, onProgress, signal } = opts;

  // 1. Instant browser cache check
  if (cacheKey && !bypassCache) {
    const cached = await readCachedModel(cacheKey, expectedBytes);
    if (cached) {
      onProgress?.({ loaded: cached.byteLength, total: cached.byteLength, mbps: 0, viaRelay: false, fromCache: true });
      return { buffer: cached, fromCache: true };
    }
  }

  const startedAt = performance.now();
  let totalLoaded = 0;
  let usingRelay = !directUrl || !directToken;
  let directAllowed = Boolean(directUrl && directToken);

  const report = (delta: number) => {
    totalLoaded += delta;
    const elapsedSec = Math.max(0.15, (performance.now() - startedAt) / 1000);
    const mbps = totalLoaded / (1024 * 1024) / elapsedSec;
    onProgress?.({
      loaded: expectedBytes > 0 ? Math.min(expectedBytes, totalLoaded) : totalLoaded,
      total: expectedBytes,
      mbps,
      viaRelay: usingRelay,
    });
  };

  async function fetchRangeOnce(range: string | null): Promise<{ res: Response; usedRelay: boolean }> {
    // Try direct single-hop Colab request first if available (avoids Vercel/Cloud Run double hop)
    if (directAllowed && directUrl && directToken) {
      try {
        const headers: Record<string, string> = { Authorization: `Bearer ${directToken}` };
        if (range) headers.Range = range;
        const res = await fetch(directUrl, {
          method: "GET",
          headers,
          mode: "cors",
          cache: "no-store",
          signal,
        });
        if (res.ok || res.status === 206) {
          return { res, usedRelay: false };
        }
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          throw Object.assign(new Error(await parseErrText(res)), { fatal: true, status: res.status });
        }
        // Any other error: switch remaining chunks to relay
        directAllowed = false;
        usingRelay = true;
      } catch (e) {
        if ((e as { fatal?: boolean })?.fatal || signal?.aborted) throw e;
        // Direct CORS (e.g., older notebook without Range in CORS allow_headers) -> switch to relay seamlessly
        directAllowed = false;
        usingRelay = true;
      }
    }

    usingRelay = true;
    const res = await fetchRelay(range, signal);
    if (!res.ok && res.status !== 206) {
      const msg = await parseErrText(res);
      const fatal = res.status === 401 || res.status === 403 || res.status === 404;
      throw Object.assign(new Error(msg), { fatal, status: res.status });
    }
    return { res, usedRelay: true };
  }

  // Single-request path when file is small (<= 1 MB) or size unknown
  if (expectedBytes <= CHUNK_BYTES) {
    const { res } = await fetchRangeOnce(null);
    const buf = await readStreamWithCallback(res, 25_000, report, signal);
    const valid = assertValidOnnxBytes(buf, expectedBytes || undefined);
    if (cacheKey) void writeCachedModel(cacheKey, valid);
    return { buffer: valid, fromCache: false };
  }

  // Parallel 1 MB chunked Range download
  const ranges: Array<{ start: number; end: number; want: number }> = [];
  for (let start = 0; start < expectedBytes; start += CHUNK_BYTES) {
    const end = Math.min(expectedBytes - 1, start + CHUNK_BYTES - 1);
    ranges.push({ start, end, want: end - start + 1 });
  }

  const assembled = new Uint8Array(expectedBytes);
  let nextIdx = 0;
  let fullFileReturned: ArrayBuffer | null = null;

  // Probe chunk 0 first so we immediately know whether direct CORS works (prevents 4 duplicate CORS failures)
  const downloadChunk = async (chunkIdx: number) => {
    const { start, end, want } = ranges[chunkIdx];
    const rangeHeader = `bytes=${start}-${end}`;
    let lastErr: unknown = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal?.aborted) throw new Error("Download cancelled.");
      let chunkAdded = 0;
      try {
        const { res } = await fetchRangeOnce(rangeHeader);
        const buf = await readStreamWithCallback(
          res,
          20_000,
          (d) => {
            chunkAdded += d;
            report(d);
          },
          signal,
        );
        if (res.status === 200 && buf.byteLength === expectedBytes) {
          fullFileReturned = buf;
          return;
        }
        if (buf.byteLength !== want) {
          throw new Error(`Chunk truncated (${buf.byteLength}/${want} bytes)`);
        }
        assembled.set(new Uint8Array(buf), start);
        return;
      } catch (e) {
        // Roll back progress from failed attempt before retrying
        if (chunkAdded > 0) totalLoaded = Math.max(0, totalLoaded - chunkAdded);
        lastErr = e;
        if ((e as { fatal?: boolean })?.fatal || signal?.aborted) throw e;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("Failed to download model chunk.");
  };

  // Run chunk 0 first to warm local SSD cache on Colab + detect direct vs relay once
  await downloadChunk(0);
  if (fullFileReturned) {
    const valid = assertValidOnnxBytes(fullFileReturned, expectedBytes);
    if (cacheKey) void writeCachedModel(cacheKey, valid);
    return { buffer: valid, fromCache: false };
  }

  nextIdx = 1;
  const worker = async () => {
    while (!fullFileReturned) {
      const idx = nextIdx++;
      if (idx >= ranges.length) return;
      await downloadChunk(idx);
    }
  };

  await Promise.all(Array.from({ length: Math.min(PARALLEL_CHUNKS, ranges.length - 1) }, worker));

  const finalBuf = fullFileReturned ?? assembled.buffer;
  const valid = assertValidOnnxBytes(finalBuf, expectedBytes);
  if (cacheKey) void writeCachedModel(cacheKey, valid);
  return { buffer: valid, fromCache: false };
}
