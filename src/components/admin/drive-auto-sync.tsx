"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { isColabConfigured } from "@/lib/colab/config";
import { pullDbFromDrive, type DriveDbSnapshot } from "@/lib/colab/sync";
import { LOCAL_MODE } from "@/lib/local/mode";

/**
 * On initial mount in Google Drive / local mode, if the local store has no datasets yet
 * and a Colab Worker is already configured, automatically restores datasets & labels from
 * Google Drive (`supabox.json`) and refreshes the current view.
 */
export function DriveAutoSync() {
  const router = useRouter();
  const ranRef = useRef(false);

  useEffect(() => {
    if (ranRef.current || !LOCAL_MODE || !isColabConfigured()) return;
    ranRef.current = true;

    void (async () => {
      try {
        const snapRes = await fetch("/api/local-sync", { cache: "no-store" });
        if (!snapRes.ok) return;
        const snap = (await snapRes.json()) as { data?: DriveDbSnapshot };
        const localCount = Array.isArray(snap.data?.datasets) ? snap.data.datasets.length : 0;
        if (localCount > 0) return;

        const summary = await pullDbFromDrive();
        if (summary?.direction === "pulled" && summary.datasets > 0) {
          router.refresh();
        }
      } catch {
        // Tunnel may be offline until the user starts Colab; ignore silently.
      }
    })();
  }, [router]);

  return null;
}
