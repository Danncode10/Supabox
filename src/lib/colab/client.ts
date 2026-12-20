"use client";

import { getColabConfig, normalizeColabUrl, type ColabConfig } from "./config";

export const DEFAULT_TIMEOUT_MS = 20_000;
export const UPLOAD_TIMEOUT_MS = 60_000;
export const EXPORT_TIMEOUT_MS = 180_000;

export class ColabError extends Error {
  code: "not_configured" | "offline" | "timeout" | "unauthorized" | "http_error";
  status?: number;

  constructor(
    code: ColabError["code"],
    message: string,
    status?: number,
  ) {
    super(message);
    this.name = "ColabError";
    this.code = code;
    this.status = status;
  }
}

export interface ColabHealthResponse {
  status: string;
  service?: string;
  authenticated?: boolean;
  gpu?: string;
  cuda_available?: boolean;
  drive_mounted?: boolean;
  storage_root?: string;
  latencyMs?: number;
}

export type ColabFileCategory = "inputs" | "labels" | "outputs" | "models";

export interface ColabFileEntry {
  category: ColabFileCategory;
  path: string;
  name: string;
  bytes: number;
  updated_at: string;
}

export interface ColabFilesResponse {
  storage_root: string;
  total_bytes: number;
  counts: {
    inputs: number;
    labels?: number;
    outputs: number;
    models: number;
  };
  inputs: ColabFileEntry[];
  labels?: ColabFileEntry[];
  outputs: ColabFileEntry[];
  models: ColabFileEntry[];
}

export interface ColabTrainState {
  state: "idle" | "preparing" | "training" | "exporting" | "done" | "error" | "stopped";
  epoch?: number;
  epochs?: number;
  mAP50?: number | null;
  images?: number;
  prepared?: number;
  total?: number;
  device?: string;
  message?: string;
  startedAt?: string;
  updatedAt?: string;
}

export interface ColabModelMeta {
  names?: string[];
  imgsz?: number;
  baseModel?: string;
  epochs?: number;
  device?: string;
  trainedAt?: string;
  mAP50?: number | null;
  mAP50_95?: number | null;
}

export interface ColabTrainStatusResponse {
  ok: boolean;
  dataset_id: string;
  gpu: string;
  cuda_available: boolean;
  train: ColabTrainState;
  model: {
    available: boolean;
    path?: string;
    bytes?: number;
    updatedAt?: string;
    meta?: ColabModelMeta | null;
  };
}

export interface ColabExportEntry {
  zip_path: string;
  source_path?: string;
  text_content?: string;
}

export interface ColabExportResponse {
  ok: boolean;
  file_path: string;
  filename: string;
  bytes: number;
  image_count: number;
  label_count: number;
}

export interface ColabUploadResponse {
  ok: boolean;
  action: "upload";
  path: string;
  bytes: number;
  thumb_path?: string | null;
}

function resolveConfig(override?: Partial<ColabConfig>): { url: string; token: string } {
  const stored = getColabConfig();
  const rawUrl = override?.url ?? stored.url;
  const token = (override?.token ?? stored.token).trim();
  if (!rawUrl.trim()) {
    throw new ColabError(
      "not_configured",
      "Colab Worker is not configured. Open Colab Compute Settings and paste your Cloudflare Tunnel URL and API token.",
    );
  }
  const checked = normalizeColabUrl(rawUrl);
  if (!checked.ok) {
    throw new ColabError("not_configured", checked.error);
  }
  return { url: checked.url, token };
}

function encodeFilePath(path: string): string {
  return path
    .replace(/^\/+/, "")
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      mode: "cors",
    });
  } catch (e) {
    if ((e as Error)?.name === "AbortError") {
      throw new ColabError(
        "timeout",
        `Colab Worker timed out after ${Math.round(timeoutMs / 1000)}s. Check that the Colab notebook is still running.`,
      );
    }
    throw new ColabError(
      "offline",
      "Could not reach the Colab Worker. Verify the Cloudflare Tunnel is active and the URL is up to date.",
    );
  } finally {
    clearTimeout(timer);
  }
}

async function parseErrorDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  if (!text) return `Worker returned HTTP ${res.status}`;
  try {
    const json = JSON.parse(text) as { detail?: string; error?: string; message?: string };
    return json.detail || json.error || json.message || `Worker returned HTTP ${res.status}`;
  } catch {
    return text.slice(0, 200);
  }
}

function assertAuthHeader(token: string): Record<string, string> {
  if (!token) {
    throw new ColabError(
      "not_configured",
      "API Token is missing. Paste the Bearer token printed by your Colab notebook in Colab Compute Settings.",
    );
  }
  return { Authorization: `Bearer ${token}` };
}

/** Pings GET {colabUrl}/health and validates Bearer token if provided. */
export async function checkColabHealth(
  override?: Partial<ColabConfig>,
  timeoutMs = 12_000,
): Promise<ColabHealthResponse> {
  const { url, token } = resolveConfig(override);
  const started = performance.now();
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetchWithTimeout(`${url}/health`, { method: "GET", headers, cache: "no-store" }, timeoutMs);
  const latencyMs = Math.round(performance.now() - started);

  if (res.status === 401 || res.status === 403) {
    throw new ColabError("unauthorized", "API token was rejected by the Colab Worker.", res.status);
  }
  if (!res.ok) {
    throw new ColabError("http_error", await parseErrorDetail(res), res.status);
  }
  const data = (await res.json()) as ColabHealthResponse;
  return { ...data, latencyMs };
}

/** Lists saved inputs, labels, outputs, and models stored in Google Drive via GET {colabUrl}/files. */
export async function listColabFiles(
  opts?: { category?: ColabFileCategory; prefix?: string; timeoutMs?: number },
  override?: Partial<ColabConfig>,
): Promise<ColabFilesResponse> {
  const { url, token } = resolveConfig(override);
  const params = new URLSearchParams();
  if (opts?.category) params.set("category", opts.category);
  if (opts?.prefix) params.set("prefix", opts.prefix);
  const qs = params.toString() ? `?${params.toString()}` : "";

  const res = await fetchWithTimeout(
    `${url}/files${qs}`,
    { method: "GET", headers: assertAuthHeader(token), cache: "no-store" },
    opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  if (res.status === 401 || res.status === 403) {
    throw new ColabError("unauthorized", "Invalid Colab API token. Check Colab Compute Settings.", res.status);
  }
  if (!res.ok) {
    throw new ColabError("http_error", await parseErrorDetail(res), res.status);
  }
  return (await res.json()) as ColabFilesResponse;
}

async function readResponseWithProgress(
  res: Response,
  stallTimeoutMs: number,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const total = Number(res.headers.get("content-length") || 0);
  if (!res.body) {
    const buf = await res.arrayBuffer();
    onProgress?.(buf.byteLength, total || buf.byteLength);
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    if (signal?.aborted) {
      await reader.cancel().catch(() => {});
      throw new ColabError("timeout", "Download cancelled.");
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const next = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void reader.cancel().catch(() => {});
          reject(new ColabError("timeout", `Download stalled for ${Math.round(stallTimeoutMs / 1000)}s.`));
        }, stallTimeoutMs);
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });

    if (next.done) break;
    if (next.value) {
      chunks.push(next.value);
      loaded += next.value.byteLength;
      onProgress?.(loaded, total);
    }
  }

  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

/** Downloads a stored file from Google Drive via GET {colabUrl}/files/{category}/{path}. */
export async function fetchColabFileBlob(
  category: ColabFileCategory,
  relativePath: string,
  timeoutMs = UPLOAD_TIMEOUT_MS,
  override?: Partial<ColabConfig>,
): Promise<Blob | null> {
  const { url, token } = resolveConfig(override);
  const encoded = encodeFilePath(relativePath);
  const res = await fetchWithTimeout(
    `${url}/files/${category}/${encoded}`,
    { method: "GET", headers: assertAuthHeader(token), cache: "no-store" },
    timeoutMs,
  );
  if (res.status === 404) return null;
  if (res.status === 401 || res.status === 403) {
    throw new ColabError("unauthorized", "Invalid Colab API token. Check Colab Compute Settings.", res.status);
  }
  if (!res.ok) {
    throw new ColabError("http_error", await parseErrorDetail(res), res.status);
  }
  return await res.blob();
}

function validateOnnxBuffer(buf: ArrayBuffer, expectedBytes?: number): ArrayBuffer {
  if (buf.byteLength === 0) {
    throw new ColabError("http_error", "Downloaded best.onnx was empty (0 bytes).");
  }
  const head = new Uint8Array(buf, 0, Math.min(64, buf.byteLength));
  // Detect accidental HTML / JSON error pages returned as 200 OK
  const firstNonSpace = head.find((b) => b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d);
  if (firstNonSpace === 0x3c /* '<' */ || firstNonSpace === 0x7b /* '{' */) {
    const preview = new TextDecoder().decode(head).replace(/\s+/g, " ").trim();
    throw new ColabError("http_error", `Expected ONNX binary but received text response: ${preview}`);
  }
  if (expectedBytes && expectedBytes > 0 && buf.byteLength !== expectedBytes) {
    throw new ColabError(
      "http_error",
      `Incomplete ONNX download: got ${(buf.byteLength / (1024 * 1024)).toFixed(2)} MB of ${(expectedBytes / (1024 * 1024)).toFixed(2)} MB.`,
    );
  }
  return buf;
}

const CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB chunks avoid Cloudflare Quick Tunnel stream truncation

/**
 * Downloads a trained ONNX model reliably via the same-origin `/api/colab-model` streaming relay
 * in verified 2 MB HTTP Range chunks (falling back to single-stream download if Range is unsupported).
 * Verifies exact byte length so truncated downloads never reach ONNX Runtime.
 */
export async function fetchColabModelBuffer(
  relativePath: string,
  opts?: {
    expectedBytes?: number;
    onProgress?: (loaded: number, total: number, viaProxy: boolean) => void;
    signal?: AbortSignal;
  },
  override?: Partial<ColabConfig>,
): Promise<ArrayBuffer> {
  const { url, token } = resolveConfig(override);
  assertAuthHeader(token);
  const expectedBytes = opts?.expectedBytes ?? 0;

  // Use 2 MB Range chunks via /api/colab-model whenever total size is known (> 2 MB).
  // FastAPI FileResponse supports HTTP Range natively, and small chunks never stall or truncate on Cloudflare Tunnel.
  if (expectedBytes > CHUNK_SIZE && url.startsWith("https://") && url.includes(".trycloudflare.com")) {
    const assembled = new Uint8Array(expectedBytes);
    let offset = 0;

    while (offset < expectedBytes) {
      if (opts?.signal?.aborted) throw new ColabError("timeout", "Download cancelled.");
      const end = Math.min(expectedBytes - 1, offset + CHUNK_SIZE - 1);
      const wantLen = end - offset + 1;

      let chunkBuf: ArrayBuffer | null = null;
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await fetch("/api/colab-model", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              colabUrl: url,
              token,
              path: relativePath,
              range: `bytes=${offset}-${end}`,
            }),
            signal: opts?.signal,
            cache: "no-store",
          });
          if (!res.ok && res.status !== 206) {
            throw new ColabError(
              res.status === 401 || res.status === 403 ? "unauthorized" : "http_error",
              await parseErrorDetail(res),
              res.status,
            );
          }
          const buf = await readResponseWithProgress(
            res,
            20_000,
            (loaded) => opts?.onProgress?.(Math.min(expectedBytes, offset + loaded), expectedBytes, true),
            opts?.signal,
          );
          // If server ignored Range and returned the entire file (HTTP 200), validate & return it immediately.
          if (res.status === 200 && buf.byteLength === expectedBytes) {
            opts?.onProgress?.(expectedBytes, expectedBytes, true);
            return validateOnnxBuffer(buf, expectedBytes);
          }
          if (buf.byteLength !== wantLen) {
            throw new ColabError("http_error", `Chunk truncated (${buf.byteLength}/${wantLen} bytes)`);
          }
          chunkBuf = buf;
          break;
        } catch (e) {
          lastErr = e;
          if (opts?.signal?.aborted) throw e;
          if (e instanceof ColabError && (e.code === "unauthorized" || e.status === 404)) throw e;
        }
      }

      if (!chunkBuf) {
        throw lastErr instanceof Error ? lastErr : new ColabError("offline", "Failed to download model chunk.");
      }
      assembled.set(new Uint8Array(chunkBuf), offset);
      offset += chunkBuf.byteLength;
      opts?.onProgress?.(offset, expectedBytes, true);
    }

    return validateOnnxBuffer(assembled.buffer, expectedBytes);
  }

  // Fallback for localhost workers or unknown file sizes: single stream with stall guard + verification.
  const encoded = encodeFilePath(relativePath);
  const res = await fetchWithTimeout(
    `${url}/files/models/${encoded}`,
    { method: "GET", headers: assertAuthHeader(token), cache: "no-store" },
    15_000,
  );
  if (res.status === 401 || res.status === 403) {
    throw new ColabError("unauthorized", "Invalid Colab API token. Check Colab Compute Settings.", res.status);
  }
  if (res.status === 404) {
    throw new ColabError("http_error", "Trained best.onnx file was not found on Google Drive.", 404);
  }
  if (!res.ok) {
    throw new ColabError("http_error", await parseErrorDetail(res), res.status);
  }
  const buf = await readResponseWithProgress(
    res,
    20_000,
    (loaded, total) => opts?.onProgress?.(loaded, total || expectedBytes, false),
    opts?.signal,
  );
  return validateOnnxBuffer(buf, expectedBytes || undefined);
}

/** Calls POST {colabUrl}/process with a JSON payload and Bearer token auth. */
export async function colabProcessJson<T>(
  payload: Record<string, unknown>,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  override?: Partial<ColabConfig>,
): Promise<T> {
  const { url, token } = resolveConfig(override);
  const res = await fetchWithTimeout(
    `${url}/process`,
    {
      method: "POST",
      headers: {
        ...assertAuthHeader(token),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    timeoutMs,
  );
  if (res.status === 401 || res.status === 403) {
    throw new ColabError("unauthorized", "Invalid Colab API token. Check Colab Compute Settings.", res.status);
  }
  if (!res.ok) {
    throw new ColabError("http_error", await parseErrorDetail(res), res.status);
  }
  return (await res.json()) as T;
}

/** Uploads a file (and optional thumbnail) via POST {colabUrl}/process as multipart/form-data. */
export async function colabUploadFile(params: {
  datasetId: string;
  path: string;
  file: Blob;
  filename: string;
  thumbPath?: string;
  thumb?: Blob | null;
  category?: ColabFileCategory;
}): Promise<ColabUploadResponse> {
  const { url, token } = resolveConfig();
  const form = new FormData();
  form.set("action", "upload");
  form.set("dataset_id", params.datasetId);
  form.set("category", params.category ?? "inputs");
  form.set("path", params.path);
  form.set("file", params.file, params.filename);
  if (params.thumb && params.thumbPath) {
    form.set("thumb_path", params.thumbPath);
    form.set("thumb", params.thumb, "thumb.jpg");
  }

  const res = await fetchWithTimeout(
    `${url}/process`,
    {
      method: "POST",
      headers: assertAuthHeader(token),
      body: form,
    },
    UPLOAD_TIMEOUT_MS,
  );
  if (res.status === 401 || res.status === 403) {
    throw new ColabError("unauthorized", "Invalid Colab API token. Check Colab Compute Settings.", res.status);
  }
  if (!res.ok) {
    throw new ColabError("http_error", await parseErrorDetail(res), res.status);
  }
  return (await res.json()) as ColabUploadResponse;
}

/** Deletes one or more relative paths from Google Drive via POST {colabUrl}/process. */
export async function colabDeletePaths(paths: string[], category: ColabFileCategory = "inputs"): Promise<number> {
  if (paths.length === 0) return 0;
  const res = await colabProcessJson<{ ok: boolean; removed: number }>({
    action: "delete",
    category,
    paths,
  });
  return res.removed ?? 0;
}

/** Deletes all stored files and models for a dataset from Google Drive via POST {colabUrl}/process. */
export async function colabDeleteDataset(datasetId: string): Promise<number> {
  const res = await colabProcessJson<{ ok: boolean; removed: number }>({
    action: "delete_dataset",
    dataset_id: datasetId,
  });
  return res.removed ?? 0;
}
