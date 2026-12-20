"use client";

import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { colabDeletePaths } from "@/lib/colab/client";
import { isColabConfigured } from "@/lib/colab/config";
import { forgetSignedUrls } from "@/lib/supabase/signed-urls";
import { thumbPathOf } from "@/lib/thumbs";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api } from "./ui";

/** Danger zone: wipes images, boxes and files after an export to free free-tier space. */
export function ResetPanel({
  datasetId, datasetName, lastExportedAt, onChanged,
}: { datasetId: string; datasetName: string; lastExportedAt: string | null; onChanged: () => void }) {
  const [typed, setTyped] = useState("");
  const [deleteClasses, setDeleteClasses] = useState(false);
  const [force, setForce] = useState(false);
  const [newStart, setNewStart] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const exported = lastExportedAt !== null;
  const canReset = typed === datasetName && (exported || force);

  async function reset() {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const r = await api<{ imagesRemoved: number; imagePaths?: string[] }>(`/api/datasets/${datasetId}/reset`, {
        method: "POST",
        body: JSON.stringify({ deleteClasses, force, newStart: newStart === "" ? undefined : Number(newStart) }),
      });
      const paths = (r.imagePaths ?? []).flatMap((p) => [p, thumbPathOf(p)]);
      if (paths.length > 0) {
        forgetSignedUrls(paths);
        if (isColabConfigured()) {
          await colabDeletePaths(paths).catch(() => {});
        }
      }
      if (isColabConfigured()) {
        const { scheduleDriveDbSync } = await import("@/lib/colab/sync");
        scheduleDriveDbSync(100);
      }
      setMsg(`Reset complete: ${r.imagesRemoved} images removed.`);
      setTyped("");
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  }

  return (
    <Card aria-labelledby="rs-h" role="region" className="border-danger/40 bg-danger/5">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-danger">
          <AlertTriangle className="size-4" aria-hidden />
          <h2 id="rs-h">Danger zone: reset dataset</h2>
        </CardTitle>
        <CardDescription>
          Deletes all images, boxes and stored files to free space. Make sure the export finished downloading first.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!exported && (
          <label className="flex min-h-12 items-center gap-3 text-sm">
            <input type="checkbox" className="size-5 shrink-0 accent-danger" checked={force} onChange={(e) => setForce(e.target.checked)} />
            Override: reset without exporting
          </label>
        )}
        <label className="flex min-h-12 items-center gap-3 text-sm">
          <input type="checkbox" className="size-5 shrink-0 accent-danger" checked={deleteClasses} onChange={(e) => setDeleteClasses(e.target.checked)} />
          Also delete classes
        </label>
        <Field label="New start number (optional)" htmlFor="rs-start">
          <Input id="rs-start" type="number" min={0} inputMode="numeric" value={newStart} onChange={(e) => setNewStart(e.target.value)} />
        </Field>
        <Field
          label={<>Type <strong className="font-semibold">{datasetName}</strong> to confirm</>}
          htmlFor="rs-confirm"
        >
          <Input id="rs-confirm" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </Field>
        <Button variant="destructive" size="lg" className="w-full" loading={busy} disabled={!canReset} onClick={reset}>
          {busy ? "Resetting..." : "Reset dataset"}
        </Button>
        {msg && (
          <Alert variant="success">
            <AlertDescription className="text-foreground">{msg}</AlertDescription>
          </Alert>
        )}
        {err && (
          <Alert variant="danger">
            <AlertDescription>{err}</AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}
