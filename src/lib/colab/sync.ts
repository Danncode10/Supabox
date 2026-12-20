"use client";

import { LOCAL_MODE } from "@/lib/local/mode";
import { colabProcessJson } from "./client";
import { isColabConfigured, type ColabConfig } from "./config";

export interface DriveDbSnapshot {
  profiles?: unknown[];
  datasets?: unknown[];
  classes?: unknown[];
  images?: unknown[];
  annotations?: unknown[];
  dataset_shares?: unknown[];
  folders?: Record<string, string>;
}

export interface DriveSyncSummary {
  direction: "pulled" | "pushed" | "empty";
  datasets: number;
  images: number;
  annotations: number;
  labelFilesWritten?: number;
}

export const DRIVE_SYNC_EVENT = "supabox:drive-synced";

let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let inflightPush: Promise<void> | null = null;
let queuedPush = false;

/**
 * Reads the current metadata snapshot from `/api/local-sync` and saves it (plus per-image
 * YOLO `.txt` label files) to Google Drive via `POST {colabUrl}/process` (`action: "db_save"`).
 */
export async function pushDbToDrive(override?: Partial<ColabConfig>): Promise<DriveSyncSummary | null> {
  if (!LOCAL_MODE) return null;
  if (!override && !isColabConfigured()) return null;

  const snapRes = await fetch("/api/local-sync", { cache: "no-store" });
  if (!snapRes.ok) return null;
  const snapJson = (await snapRes.json()) as { data?: DriveDbSnapshot };
  if (!snapJson.data) return null;

  const saved = await colabProcessJson<{
    ok: boolean;
    datasets: number;
    images: number;
    annotations: number;
    label_files_written: number;
  }>(
    {
      action: "db_save",
      db: snapJson.data,
    },
    30_000,
    override,
  );

  const summary: DriveSyncSummary = {
    direction: "pushed",
    datasets: saved.datasets ?? 0,
    images: saved.images ?? 0,
    annotations: saved.annotations ?? 0,
    labelFilesWritten: saved.label_files_written ?? 0,
  };
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(DRIVE_SYNC_EVENT, { detail: summary }));
  }
  return summary;
}

/**
 * Pulls existing datasets, classes, images, and labels from Google Drive `supabox.json`.
 * If Google Drive has existing datasets, hydrates the app from Drive so previous work
 * reappears immediately. If Drive is empty and the app has local datasets, pushes them to Drive.
 */
export async function pullDbFromDrive(override?: Partial<ColabConfig>): Promise<DriveSyncSummary | null> {
  if (!LOCAL_MODE) return null;
  if (!override && !isColabConfigured()) return null;

  const res = await colabProcessJson<{
    ok: boolean;
    exists: boolean;
    db: DriveDbSnapshot | null;
  }>(
    { action: "db_load" },
    20_000,
    override,
  );

  const remoteDatasets = Array.isArray(res.db?.datasets) ? res.db.datasets.length : 0;
  if (res.exists && res.db && remoteDatasets > 0) {
    const hydrateRes = await fetch("/api/local-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ db: res.db }),
    });
    if (!hydrateRes.ok) {
      throw new Error("Could not load Drive database into the app.");
    }
    const hydrated = (await hydrateRes.json()) as {
      data: { datasets: number; classes: number; images: number; annotations: number };
    };
    const summary: DriveSyncSummary = {
      direction: "pulled",
      datasets: hydrated.data.datasets,
      images: hydrated.data.images,
      annotations: hydrated.data.annotations,
    };
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("supabox:datasets-changed"));
      window.dispatchEvent(new CustomEvent(DRIVE_SYNC_EVENT, { detail: summary }));
    }
    return summary;
  }

  // Drive has no supabox.json yet: if we already created datasets locally, back them up to Drive.
  const localRes = await fetch("/api/local-sync", { cache: "no-store" });
  if (localRes.ok) {
    const localJson = (await localRes.json()) as { data?: DriveDbSnapshot };
    const localDatasets = Array.isArray(localJson.data?.datasets) ? localJson.data.datasets.length : 0;
    if (localDatasets > 0) {
      return await pushDbToDrive(override);
    }
  }

  return { direction: "empty", datasets: 0, images: 0, annotations: 0 };
}

/**
 * Debounced background sync to Google Drive. Coalesces rapid bounding-box or upload mutations
 * so Drive always receives the latest `supabox.json` and YOLO `.txt` label files.
 */
export function scheduleDriveDbSync(delayMs = 400): void {
  if (typeof window === "undefined" || !LOCAL_MODE || !isColabConfigured()) return;
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    if (inflightPush) {
      queuedPush = true;
      return;
    }
    const run = async () => {
      try {
        await pushDbToDrive();
      } catch {
        /* tunnel may be temporarily offline; next edit or manual Sync retries */
      } finally {
        inflightPush = null;
        if (queuedPush) {
          queuedPush = false;
          scheduleDriveDbSync(300);
        }
      }
    };
    inflightPush = run();
  }, delayMs);
}
