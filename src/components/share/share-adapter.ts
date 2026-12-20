"use client";

import type { AnnotatorAdapter, AnnotatorSession, LoadedImage } from "@/components/annotator/adapter";
import { thumbPathOf } from "@/lib/thumbs";
import type { ClassDef, DraftBox, ImageRecord, ImageStatus } from "@/lib/types";

export interface SharedModelInfo {
  available: boolean;
  path?: string;
  bytes?: number;
  updatedAt?: string;
  meta?: {
    names?: string[];
    imgsz?: number;
    baseModel?: string;
    epochs?: number;
    device?: string;
    trainedAt?: string;
    mAP50?: number | null;
    mAP50_95?: number | null;
  } | null;
}

export interface SharedDatasetPayload {
  ok: boolean;
  role: "tester" | "labeler";
  username: string;
  gpu?: string;
  cuda_available?: boolean;
  drive_mounted?: boolean;
  dataset: {
    id: string;
    name: string;
    status: string;
    name_prefix: string;
    next_number: number;
    number_pad: number;
  };
  classes: Array<{
    id: string;
    dataset_id: string;
    name: string;
    idx: number;
    color: string;
  }>;
  model: SharedModelInfo;
  images?: Array<{
    id: string;
    dataset_id: string;
    name: string;
    number: number;
    storage_path: string;
    width: number;
    height: number;
    bytes: number;
    status: ImageStatus;
    labeled_by: string | null;
    labeled_at: string | null;
    created_at: string;
  }>;
  annotations?: Array<{
    id: string;
    image_id: string;
    class_id: string;
    x: number;
    y: number;
    w: number;
    h: number;
  }>;
}

async function parseErr(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  if (!text) return `Request failed (HTTP ${res.status})`;
  try {
    const json = JSON.parse(text) as { error?: string; detail?: string };
    return json.error || json.detail || `Request failed (HTTP ${res.status})`;
  } catch {
    return text.slice(0, 200);
  }
}

export async function fetchSharedDataset(
  slug: string,
  datasetId: string,
  token: string,
): Promise<SharedDatasetPayload> {
  const res = await fetch(
    `/api/share/dataset?w=${encodeURIComponent(slug)}&datasetId=${encodeURIComponent(datasetId)}`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    },
  );
  if (!res.ok) throw new Error(await parseErr(res));
  return (await res.json()) as SharedDatasetPayload;
}

export async function fetchSharedFileUrl(
  slug: string,
  datasetId: string,
  relPath: string,
  token: string,
): Promise<string> {
  const res = await fetch(
    `/api/share/file?w=${encodeURIComponent(slug)}&datasetId=${encodeURIComponent(datasetId)}&path=${encodeURIComponent(relPath)}`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    },
  );
  if (!res.ok) throw new Error(await parseErr(res));
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

/**
 * Downloads best.onnx fast using browser Cache API + 4x parallel 1 MB streaming chunks
 * (direct to Colab first, seamless fallback to /api/share/model relay).
 */
export async function fetchSharedModelBuffer(params: {
  slug: string;
  datasetId: string;
  token: string;
  expectedBytes?: number;
  updatedAt?: string;
  bypassCache?: boolean;
  onProgress?: (loaded: number, total: number, meta?: { mbps: number; fromCache?: boolean; viaRelay: boolean }) => void;
  signal?: AbortSignal;
}): Promise<{ buffer: ArrayBuffer; fromCache: boolean }> {
  const { slug, datasetId, token, expectedBytes = 0, updatedAt = "", bypassCache = false, onProgress, signal } = params;
  const { downloadModelParallel } = await import("@/lib/colab/model-cache");

  const validSlug = /^[a-z0-9](?:[a-z0-9-]{1,78}[a-z0-9])?$/i.test(slug.trim()) ? slug.trim().toLowerCase() : null;
  const directUrl = validSlug ? `https://${validSlug}.trycloudflare.com/share/${datasetId.toLowerCase()}/model` : undefined;
  const cacheKey = expectedBytes > 0 ? `share:${datasetId.toLowerCase()}:${updatedAt}:${expectedBytes}` : undefined;

  return await downloadModelParallel({
    cacheKey,
    bypassCache,
    expectedBytes,
    directUrl,
    directToken: token,
    signal,
    onProgress: (p) => onProgress?.(p.loaded, p.total, { mbps: p.mbps, fromCache: p.fromCache, viaRelay: p.viaRelay }),
    fetchRelay: (range, sig) =>
      fetch("/api/share/model", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(range ? { slug, datasetId, range } : { slug, datasetId }),
        signal: sig,
        cache: "no-store",
      }),
  });
}

/**
 * AnnotatorAdapter backed by the role-scoped `/api/share/*` endpoints so invited Labelers
 * get the full Supabox bounding-box editor without touching admin APIs or master tokens.
 */
export function createShareAnnotatorAdapter(opts: {
  slug: string;
  datasetId: string;
  token: string;
  onDataChanged?: () => void;
}): AnnotatorAdapter & { dispose(): void } {
  const { slug, datasetId, token, onDataChanged } = opts;
  const imageById = new Map<string, ImageRecord>();
  const boxesByImage = new Map<string, DraftBox[]>();
  const urlCache = new Map<string, string>();
  const inflight = new Map<string, Promise<string>>();

  async function getBlobUrl(relPath: string): Promise<string> {
    const cached = urlCache.get(relPath);
    if (cached) return cached;
    const pending = inflight.get(relPath);
    if (pending) return pending;
    const job = fetchSharedFileUrl(slug, datasetId, relPath, token)
      .then((u) => {
        urlCache.set(relPath, u);
        return u;
      })
      .finally(() => inflight.delete(relPath));
    inflight.set(relPath, job);
    return job;
  }

  return {
    async loadSession(): Promise<AnnotatorSession> {
      const data = await fetchSharedDataset(slug, datasetId, token);
      const classes: ClassDef[] = data.classes.map((c) => ({
        id: c.id,
        datasetId: c.dataset_id,
        name: c.name,
        index: c.idx,
        color: c.color,
      }));
      const images: ImageRecord[] = (data.images ?? []).map((i) => ({
        id: i.id,
        datasetId: i.dataset_id,
        name: i.name,
        number: i.number,
        storagePath: i.storage_path,
        width: i.width,
        height: i.height,
        bytes: i.bytes,
        status: i.status,
        labeledBy: i.labeled_by,
        labeledAt: i.labeled_at,
        createdAt: i.created_at,
      }));
      imageById.clear();
      for (const img of images) imageById.set(img.id, img);

      boxesByImage.clear();
      for (const a of data.annotations ?? []) {
        const list = boxesByImage.get(a.image_id) ?? [];
        list.push({ id: a.id, classId: a.class_id, x: a.x, y: a.y, w: a.w, h: a.h });
        boxesByImage.set(a.image_id, list);
      }

      return {
        datasetName: data.dataset.name,
        isAdmin: false,
        classes,
        images,
      };
    },

    async loadImage(imageId: string): Promise<LoadedImage> {
      const img = imageById.get(imageId);
      if (!img) throw new Error("Image not found");
      const url = await getBlobUrl(img.storagePath);
      return {
        url,
        boxes: [...(boxesByImage.get(imageId) ?? [])],
      };
    },

    async saveBoxes(imageId: string, boxes: DraftBox[]): Promise<void> {
      const res = await fetch("/api/share/annotations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          slug,
          datasetId,
          imageId,
          boxes: boxes.map((b) => ({
            id: b.id,
            class_id: b.classId,
            x: b.x,
            y: b.y,
            w: b.w,
            h: b.h,
          })),
        }),
      });
      if (!res.ok) throw new Error(await parseErr(res));
      boxesByImage.set(imageId, [...boxes]);
      onDataChanged?.();
    },

    async setImageStatus(imageId: string, status: ImageStatus): Promise<void> {
      const res = await fetch("/api/share/annotations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ slug, datasetId, imageId, status }),
      });
      if (!res.ok) throw new Error(await parseErr(res));
      const img = imageById.get(imageId);
      if (img) img.status = status;
      onDataChanged?.();
    },

    async thumbnailUrls(imageIds: string[]): Promise<Record<string, string>> {
      const out: Record<string, string> = {};
      await Promise.all(
        imageIds.slice(0, 30).map(async (id) => {
          const img = imageById.get(id);
          if (!img) return;
          const tPath = thumbPathOf(img.storagePath);
          try {
            out[id] = await getBlobUrl(tPath);
          } catch {
            try {
              out[id] = await getBlobUrl(img.storagePath);
            } catch {
              /* ignore missing thumbnail */
            }
          }
        }),
      );
      return out;
    },

    prefetchImage(imageId: string) {
      const img = imageById.get(imageId);
      if (img) void getBlobUrl(img.storagePath).catch(() => {});
    },

    dispose() {
      for (const u of urlCache.values()) URL.revokeObjectURL(u);
      urlCache.clear();
      inflight.clear();
    },
  };
}
