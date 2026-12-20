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
  version?: string;
  share_api?: boolean;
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


/**
 * Downloads a trained ONNX model fast using browser Cache API + 4x parallel 1 MB streaming Range chunks
 * (direct to Colab first, with automatic fallback to the same-origin `/api/colab-model` relay).
 * Verifies exact byte length so truncated downloads never reach ONNX Runtime.
 */
export async function fetchColabModelBuffer(
  relativePath: string,
  opts?: {
    expectedBytes?: number;
    updatedAt?: string;
    bypassCache?: boolean;
    onProgress?: (loaded: number, total: number, viaProxy: boolean, meta?: { mbps: number; fromCache?: boolean }) => void;
    signal?: AbortSignal;
  },
  override?: Partial<ColabConfig>,
): Promise<ArrayBuffer> {
  const { url, token } = resolveConfig(override);
  assertAuthHeader(token);
  const expectedBytes = opts?.expectedBytes ?? 0;
  const encoded = encodeFilePath(relativePath);
  const { downloadModelParallel } = await import("./model-cache");

  const directUrl = `${url}/files/models/${encoded}`;
  const canRelay = url.startsWith("https://") && url.includes(".trycloudflare.com");
  const cacheKey = expectedBytes > 0 ? `owner:${relativePath}:${opts?.updatedAt ?? ""}:${expectedBytes}` : undefined;

  try {
    const { buffer } = await downloadModelParallel({
      cacheKey,
      bypassCache: opts?.bypassCache,
      expectedBytes,
      directUrl,
      directToken: token,
      signal: opts?.signal,
      onProgress: (p) =>
        opts?.onProgress?.(p.loaded, p.total, p.viaRelay, { mbps: p.mbps, fromCache: p.fromCache }),
      fetchRelay: async (range, sig) => {
        if (!canRelay) {
          const headers: Record<string, string> = { ...assertAuthHeader(token) };
          if (range) headers.Range = range;
          return fetch(directUrl, { method: "GET", headers, cache: "no-store", signal: sig });
        }
        return fetch("/api/colab-model", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            range
              ? { colabUrl: url, token, path: relativePath, range }
              : { colabUrl: url, token, path: relativePath },
          ),
          signal: sig,
          cache: "no-store",
        });
      },
    });
    return buffer;
  } catch (e) {
    if (e instanceof ColabError) throw e;
    const status = (e as { status?: number })?.status;
    throw new ColabError(
      status === 401 || status === 403 ? "unauthorized" : "http_error",
      (e as Error).message || "Could not download best.onnx from Colab Worker.",
      status,
    );
  }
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
