"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Cloud, HardDrive, RefreshCw } from "lucide-react";
import { ColabError, listColabFiles, type ColabFilesResponse } from "@/lib/colab/client";
import { COLAB_CHANGE_EVENT, isColabConfigured } from "@/lib/colab/config";
import { LOCAL_MODE } from "@/lib/local/mode";
import type { StorageUsage } from "@/lib/types";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { api, fmtBytes } from "./ui";

function Meter({ name, used, limit }: { name: string; used: number; limit: number }) {
  const pct = Math.min(100, (used / limit) * 100);
  const tone = pct >= 95 ? "danger" : pct >= 80 ? "warning" : "primary";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium">{name}</span>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">{pct.toFixed(1)}%</span>
      </div>
      <Progress value={pct} tone={tone} aria-label={`${name} used`} />
      <span className="font-mono text-xs tabular-nums text-muted-foreground">
        {fmtBytes(used)} of {fmtBytes(limit)}
      </span>
    </div>
  );
}

/** Storage overview: Google Drive files via Colab Worker (`GET /files`) plus metadata index usage. */
export function UsageMeter() {
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [drive, setDrive] = useState<ColabFilesResponse | null>(null);
  const [driveErr, setDriveErr] = useState<string | null>(null);
  const [configured, setConfigured] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    const hasColab = isColabConfigured();
    setConfigured(hasColab);

    const [dbRes, driveRes] = await Promise.allSettled([
      api<StorageUsage>("/api/admin/usage"),
      hasColab ? listColabFiles() : Promise.resolve(null),
    ]);

    if (dbRes.status === "fulfilled") {
      setUsage(dbRes.value);
      setErr(null);
    } else {
      setErr((dbRes.reason as Error).message);
    }

    if (driveRes.status === "fulfilled") {
      setDrive(driveRes.value);
      setDriveErr(null);
    } else {
      setDrive(null);
      setDriveErr(driveRes.reason instanceof ColabError ? driveRes.reason.message : (driveRes.reason as Error).message);
    }

    setBusy(false);
  }, []);

  useEffect(() => {
    queueMicrotask(() => void load());
    const onChange = () => void load();
    window.addEventListener(COLAB_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(COLAB_CHANGE_EVENT, onChange);
  }, [load]);

  const dbPct = usage ? (usage.dbBytes / usage.dbLimitBytes) * 100 : 0;

  return (
    <section
      aria-labelledby="usage-h"
      className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4 [box-shadow:var(--inset-highlight),var(--elev-xs)] sm:p-6 xl:p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="usage-h" className="flex items-center gap-2 text-sm font-semibold">
          <HardDrive className="size-4 text-muted-foreground" aria-hidden />
          Google Drive &amp; Index
        </h2>
        <Button variant="ghost" size="icon-lg" className="-mr-2 md:size-8" onClick={() => void load()} disabled={busy} aria-label="Refresh usage">
          <RefreshCw className={busy ? "animate-spin" : undefined} aria-hidden />
        </Button>
      </div>

      {/* Google Drive (Colab Worker) section */}
      <div className="flex flex-col gap-2 rounded-lg border border-border bg-background/60 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-xs font-semibold">
            <Cloud className="size-3.5 text-primary" aria-hidden />
            Google Drive
          </span>
          {drive ? (
            <Badge variant="success" dot>Online</Badge>
          ) : configured ? (
            <Badge variant="danger" dot>Offline</Badge>
          ) : (
            <Badge variant="warning" dot>Not set</Badge>
          )}
        </div>
        {drive ? (
          <>
            <span className="font-mono text-base font-semibold tabular-nums">{fmtBytes(drive.total_bytes)}</span>
            <span className="font-mono text-xs text-muted-foreground">
              {drive.counts.inputs} inputs · {drive.counts.labels ?? 0} labels · {drive.counts.outputs} zips · {drive.counts.models} models
            </span>
            <Link href="/admin/compute" className="text-xs font-medium text-primary underline-offset-2 hover:underline">
              Browse Drive files →
            </Link>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">
            {driveErr ?? "Configure Colab Compute Settings to connect Google Drive storage."}
          </p>
        )}
      </div>

      {err && (
        <Alert variant="danger">
          <AlertDescription>Could not load metadata usage: {err}</AlertDescription>
        </Alert>
      )}

      {!usage && !err && (
        <div className="flex flex-col gap-4" aria-busy aria-label="Loading usage">
          <Skeleton className="h-12" />
          <Skeleton className="h-10" />
        </div>
      )}

      {usage && (
        <>
          <Meter
            name={LOCAL_MODE ? "Drive-synced index" : "Postgres metadata"}
            used={usage.dbBytes}
            limit={usage.dbLimitBytes}
          />
          <dl className="grid grid-cols-2 gap-4 border-t border-border pt-4 text-sm">
            <div className="flex flex-col gap-1">
              <dt className="text-muted-foreground">Images</dt>
              <dd className="font-mono text-lg font-semibold tabular-nums">{usage.imageCount.toLocaleString("en-US")}</dd>
            </div>
            <div className="flex flex-col gap-1">
              <dt className="text-muted-foreground">Boxes</dt>
              <dd className="font-mono text-lg font-semibold tabular-nums">{usage.boxCount.toLocaleString("en-US")}</dd>
            </div>
          </dl>
          {!LOCAL_MODE && dbPct >= 80 && (
            <Alert variant={dbPct >= 95 ? "danger" : "warning"}>
              <AlertDescription>
                Postgres metadata is over {Math.round(dbPct)}% of the free tier. Export and reset older datasets soon.
              </AlertDescription>
            </Alert>
          )}
        </>
      )}
    </section>
  );
}
