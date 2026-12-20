"use client";

import { useCallback, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { colabDeletePaths, colabUploadFile } from "@/lib/colab/client";
import { isColabConfigured } from "@/lib/colab/config";
import { forgetSignedUrls } from "@/lib/supabase/signed-urls";
import { THUMB_SIDE, thumbPathOf } from "@/lib/thumbs";
import type { UploadUrl } from "@/app/api/admin/upload-urls/route";
import { api, fmtBytes } from "./ui";

export type UploadItem = { name: string; state: "queued" | "uploading" | "done" | "error"; note?: string };

export const UPLOAD_BATCH = 20;
const CONCURRENCY = 3;
export const MAX_SIDE = 1280;
export const JPEG_QUALITY = 0.8;
// iOS/macOS often hand over HEIC with an empty MIME type, so extensions count too.
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif|tiff?)$/i;
const HEIC = /\.(heic|heif)$/i;
export const ACCEPT_ATTR = "image/*,.heic,.heif";

function isImage(f: File) {
  return f.type.startsWith("image/") || IMAGE_EXT.test(f.name);
}

function isHeic(f: File) {
  return /^image\/hei[cf]/.test(f.type) || HEIC.test(f.name);
}

/** Keeps anything that looks like an image; decoding failures are reported per file later. */
export function pickImages(list: FileList | File[] | null | undefined): { ok: File[]; rejected: number } {
  const all = Array.from(list ?? []);
  const ok = all.filter(isImage);
  return { ok, rejected: all.length - ok.length };
}

export type PreparedImage = { blob: Blob; thumb: Blob | null; ext: string; type: string; width: number; height: number };
type Prepared = PreparedImage;

/** Small JPEG preview for galleries and image lists; a few KB instead of the full image. */
export async function makeThumb(src: CanvasImageSource, w: number, h: number): Promise<Blob | null> {
  const scale = Math.min(1, THUMB_SIDE / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * scale));
  c.height = Math.max(1, Math.round(h * scale));
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob((b) => res(b), "image/jpeg", 0.7));
}

/** Native decode first (Safari reads HEIC itself); libheif WASM only loads for HEIC the browser can't read. */
async function decode(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file);
  } catch (e) {
    if (!isHeic(file)) throw new Error("unsupported or corrupt image");
    const { heicTo } = await import("heic-to/next");
    return heicTo({ blob: file, type: "bitmap" }).catch(() => {
      throw e instanceof Error ? e : new Error("could not read HEIC");
    });
  }
}

/** Every upload is stored as a JPEG of at most MAX_SIDE px to keep uploads fast and Drive tidy. */
export async function prepareImageForUpload(file: File): Promise<Prepared> {
  const bmp = await decode(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff"; // JPEG has no alpha; flatten transparent PNG/WebP onto white, not black.
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  const thumb = await makeThumb(canvas, w, h).catch(() => null);
  bmp.close();
  const blob = await new Promise<Blob>((res, rej) =>
    canvas.toBlob((b) => (b ? res(b) : rej(new Error("JPEG conversion failed"))), "image/jpeg", JPEG_QUALITY),
  );
  // An already-small JPEG can come out larger after re-encoding; keep the original then.
  const keepOriginal = file.type === "image/jpeg" && scale === 1 && file.size <= blob.size;
  return { blob: keepOriginal ? file : blob, thumb, ext: "jpg", type: "image/jpeg", width: w, height: h };
}

/**
 * Upload pipeline: client-side conversion to compressed JPEG (HEIC included), allocate sequential
 * filenames from /api/admin/upload-urls, upload image + thumbnail to Google Drive via
 * `POST {colabUrl}/process`, then insert the `images` metadata row in Postgres.
 */
export function useUploader(datasetId: string, onBatch: () => void) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const busyRef = useRef(false);

  const patch = (i: number, p: Partial<UploadItem>) =>
    setItems((cur) => cur.map((it, idx) => (idx === i ? { ...it, ...p } : it)));

  const upload = useCallback(
    async (files: File[]) => {
      if (busyRef.current || files.length === 0) return;
      if (!isColabConfigured()) {
        setErr("Colab Worker is not configured. Open Admin → Colab Compute and save your Cloudflare Tunnel URL and API token first.");
        setItems(files.map((f) => ({ name: f.name, state: "error", note: `${f.name}: Colab Worker not configured` })));
        return;
      }

      busyRef.current = true;
      setBusy(true);
      setErr(null);
      setItems(files.map((f) => ({ name: f.name, state: "queued" })));
      const supabase = createClient();
      try {
        for (let b = 0; b < files.length; b += UPLOAD_BATCH) {
          const batch = files.slice(b, b + UPLOAD_BATCH);
          batch.forEach((_, k) => patch(b + k, { state: "uploading" }));
          const prepared = await Promise.all(batch.map((f) => prepareImageForUpload(f).catch((e: Error) => e)));
          const okIdx = prepared.map((p, k) => (p instanceof Error ? -1 : k)).filter((k) => k >= 0);
          prepared.forEach((p, k) => {
            if (p instanceof Error) patch(b + k, { state: "error", note: `${batch[k].name}: ${p.message}` });
          });
          if (okIdx.length === 0) continue;

          const slots = await api<UploadUrl[]>("/api/admin/upload-urls", {
            method: "POST",
            body: JSON.stringify({
              datasetId,
              files: okIdx.map((k) => {
                const p = prepared[k] as Prepared;
                return { ext: p.ext, type: p.type };
              }),
            }),
          });

          let cursor = 0;
          const worker = async () => {
            while (cursor < okIdx.length) {
              const n = cursor++;
              const k = okIdx[n];
              const p = prepared[k] as Prepared;
              const u = slots[n];
              const tPath = thumbPathOf(u.path);
              try {
                await colabUploadFile({
                  datasetId,
                  path: u.path,
                  file: p.blob,
                  filename: `${u.name}.${p.ext}`,
                  thumbPath: p.thumb ? tPath : undefined,
                  thumb: p.thumb,
                });

                const { error: dbErr } = await supabase.from("images").insert({
                  dataset_id: datasetId,
                  name: u.name,
                  number: u.number,
                  storage_path: u.path,
                  width: p.width,
                  height: p.height,
                  bytes: p.blob.size,
                });
                if (dbErr) {
                  await colabDeletePaths([u.path, tPath]).catch(() => {});
                  throw dbErr;
                }
                forgetSignedUrls([u.path, tPath]);
                patch(b + k, { state: "done", note: `${batch[k].name} → ${u.name} (${fmtBytes(p.blob.size)})` });
              } catch (e) {
                patch(b + k, { state: "error", note: `${batch[k].name}: ${(e as Error).message}` });
              }
            }
          };
          await Promise.all(Array.from({ length: CONCURRENCY }, worker));
          onBatch();
        }
      } catch (e) {
        setErr((e as Error).message);
        setItems((cur) => cur.map((it) => (it.state === "queued" || it.state === "uploading" ? { ...it, state: "error", note: `${it.name}: not uploaded` } : it)));
      }
      busyRef.current = false;
      setBusy(false);
      onBatch();
    },
    [datasetId, onBatch],
  );

  const clear = useCallback(() => {
    if (busyRef.current) return;
    setItems([]);
    setErr(null);
  }, []);

  return { items, busy, err, upload, clear };
}

export type Uploader = ReturnType<typeof useUploader>;
