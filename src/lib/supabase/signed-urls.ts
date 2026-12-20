"use client";

import { ColabError, fetchColabFileBlob, listColabFiles } from "@/lib/colab/client";
import { COLAB_CHANGE_EVENT, isColabConfigured } from "@/lib/colab/config";

/**
 * Authenticated object-URL cache backed by the Google Colab Worker (`GET {colabUrl}/files`).
 * Replaces Supabase Storage signed URLs while preserving the same batch API for galleries
 * and the annotator canvas.
 */
const MISSING_MS = 2 * 60 * 1000;
const INDEX_TTL_MS = 15 * 1000;
const FETCH_CONCURRENCY = 6;

type Entry = { url: string | null; exp: number };

const mem = new Map<string, Entry>();
const inflight = new Map<string, Promise<string | null>>();

let indexCache: { at: number; paths: Set<string> } | null = null;
let indexInflight: Promise<Set<string> | null> | null = null;

if (typeof window !== "undefined") {
  window.addEventListener(COLAB_CHANGE_EVENT, () => {
    clearColabUrlCache();
  });
}

function clearColabUrlCache() {
  for (const entry of mem.values()) {
    if (entry.url) URL.revokeObjectURL(entry.url);
  }
  mem.clear();
  indexCache = null;
}

async function getInputIndex(): Promise<Set<string> | null> {
  if (indexCache && Date.now() - indexCache.at < INDEX_TTL_MS) {
    return indexCache.paths;
  }
  if (!indexInflight) {
    indexInflight = listColabFiles({ category: "inputs" })
      .then((res) => {
        const set = new Set(res.inputs.map((f) => f.path));
        indexCache = { at: Date.now(), paths: set };
        return set;
      })
      .catch((e) => {
        // Re-throw auth / config / offline errors so callers can surface them cleanly.
        if (e instanceof ColabError) throw e;
        return null;
      })
      .finally(() => {
        indexInflight = null;
      });
  }
  return indexInflight;
}

function fresh(path: string): Entry | null {
  const e = mem.get(path);
  if (!e) return null;
  if (e.url) return e;
  return e.exp > Date.now() ? e : null;
}

async function fetchOne(path: string): Promise<string | null> {
  const existing = fresh(path);
  if (existing) return existing.url;

  const running = inflight.get(path);
  if (running) return running;

  const job = (async () => {
    const blob = await fetchColabFileBlob("inputs", path);
    if (!blob) {
      mem.set(path, { url: null, exp: Date.now() + MISSING_MS });
      return null;
    }
    const url = URL.createObjectURL(blob);
    mem.set(path, { url, exp: Number.POSITIVE_INFINITY });
    return url;
  })().finally(() => {
    inflight.delete(path);
  });

  inflight.set(path, job);
  return job;
}

/**
 * Resolves a batch of storage paths into browser object URLs fetched from Google Drive via Colab.
 * Uses `GET {colabUrl}/files?category=inputs` to skip missing paths (e.g., absent thumbnails).
 */
export async function signedUrls(paths: string[]): Promise<Record<string, string | null>> {
  const want = [...new Set(paths.filter(Boolean))];
  const out: Record<string, string | null> = {};
  if (want.length === 0) return out;

  if (!isColabConfigured()) {
    throw new ColabError(
      "not_configured",
      "Colab Worker is not configured. Open Colab Compute Settings and paste your Cloudflare Tunnel URL and API token.",
    );
  }

  const misses = want.filter((p) => !fresh(p));
  if (misses.length > 0) {
    // Check Google Drive index once so missing thumbnails don't trigger dozens of 404s.
    const index = misses.length > 1 ? await getInputIndex() : null;
    const toFetch: string[] = [];
    for (const p of misses) {
      if (index && !index.has(p)) {
        mem.set(p, { url: null, exp: Date.now() + MISSING_MS });
      } else {
        toFetch.push(p);
      }
    }

    let cursor = 0;
    let firstFatal: unknown = null;
    const worker = async () => {
      while (cursor < toFetch.length) {
        if (firstFatal) return;
        const p = toFetch[cursor++];
        try {
          await fetchOne(p);
        } catch (e) {
          if (e instanceof ColabError && (e.code === "not_configured" || e.code === "offline" || e.code === "unauthorized" || e.code === "timeout")) {
            firstFatal = e;
            return;
          }
          mem.set(p, { url: null, exp: Date.now() + MISSING_MS });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(FETCH_CONCURRENCY, toFetch.length) }, worker));
    if (firstFatal) throw firstFatal;
  }

  for (const p of want) {
    out[p] = fresh(p)?.url ?? null;
  }
  return out;
}

/** Drop cached object URLs (e.g., after uploading a new thumbnail or deleting an image). */
export function forgetSignedUrls(paths: string[]) {
  for (const p of paths) {
    const entry = mem.get(p);
    if (entry?.url) URL.revokeObjectURL(entry.url);
    mem.delete(p);
  }
  indexCache = null;
}
