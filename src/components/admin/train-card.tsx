"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, Cloud, Cpu, Dumbbell, RefreshCw, Square, WifiOff } from "lucide-react";
import {
  ColabError,
  colabProcessJson,
  type ColabTrainState,
  type ColabTrainStatusResponse,
} from "@/lib/colab/client";
import { COLAB_CHANGE_EVENT, isColabConfigured } from "@/lib/colab/config";
import type { ExportManifest } from "@/lib/yolo/build";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { api } from "./ui";

const EPOCHS = [25, 50, 100] as const;

/** Overall 0-100: preparing 0-10, training 10-95, ONNX export 95-100. */
export function overallPercent(t: { state: string; prepared?: number; total?: number; epoch?: number; epochs?: number }): number {
  if (t.state === "preparing") return t.total ? Math.min(10, ((t.prepared ?? 0) / t.total) * 10) : 2;
  if (t.state === "training") return 10 + ((t.epoch ?? 0) / (t.epochs || 1)) * 85;
  if (t.state === "exporting") return 97;
  if (t.state === "done") return 100;
  return 0;
}

function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

const STEPS = [
  { key: "preparing", label: "Prepare Drive data" },
  { key: "training", label: "Train on Colab GPU" },
  { key: "exporting", label: "Export ONNX" },
] as const;

function Steps({ state }: { state: string }) {
  const at = STEPS.findIndex((s) => s.key === state);
  return (
    <ol className="grid grid-cols-3 gap-2" aria-label="Training steps">
      {STEPS.map((st, i) => {
        const done = i < at;
        const cur = i === at;
        return (
          <li key={st.key} aria-current={cur ? "step" : undefined} className="flex min-w-0 items-center gap-2 text-sm">
            <span
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-full border text-xs font-semibold",
                done && "border-success bg-success text-background",
                cur && "border-primary bg-primary text-primary-foreground",
                !done && !cur && "border-border text-muted-foreground",
              )}
            >
              {done ? <Check className="size-3.5" aria-hidden /> : cur ? <Spinner className="size-3.5 text-primary-foreground" /> : i + 1}
            </span>
            <span className={cn("truncate", cur ? "font-medium" : "text-muted-foreground")}>{st.label}</span>
          </li>
        );
      })}
    </ol>
  );
}

function Busy({ label, className }: { label: string; className?: string }) {
  return <div role="progressbar" aria-label={label} aria-busy className={`h-2.5 animate-pulse rounded-full bg-primary/50 ${className ?? ""}`} />;
}

const ACTIVE = new Set(["preparing", "training", "exporting"]);

/**
 * One-click YOLOv8 GPU training on the connected Google Colab Worker via `POST {colabUrl}/process`.
 * Saves trained weights, ONNX model, and meta.json directly to Google Drive `models/<datasetId>/`.
 */
export function TrainCard({
  datasetId,
  doneImages,
  onModelReady,
}: {
  datasetId: string;
  doneImages: number | null;
  onModelReady: () => void;
}) {
  const [configured, setConfigured] = useState(false);
  const [status, setStatus] = useState<ColabTrainStatusResponse | null>(null);
  const [checking, setChecking] = useState(true);
  const [epochs, setEpochs] = useState<number>(50);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const prevState = useRef<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [stopping, setStopping] = useState(false);
  const [clicked, setClicked] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    const hasCfg = isColabConfigured();
    setConfigured(hasCfg);
    if (!hasCfg) {
      setStatus(null);
      setErr(null);
      setChecking(false);
      return;
    }
    try {
      const s = await colabProcessJson<ColabTrainStatusResponse>({
        action: "train_status",
        dataset_id: datasetId,
      });
      setStatus(s);
      setErr(null);
    } catch (e) {
      setErr(e instanceof ColabError ? e.message : (e as Error).message);
    } finally {
      setChecking(false);
    }
  }, [datasetId]);

  useEffect(() => {
    queueMicrotask(() => void refresh());
    const onChange = () => {
      setChecking(true);
      void refresh();
    };
    window.addEventListener(COLAB_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(COLAB_CHANGE_EVENT, onChange);
  }, [refresh]);

  const train = status?.train ?? { state: "idle" as const };
  const active = ACTIVE.has(train.state);
  const running = busy || active;

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);

  // Poll Colab Worker while a training job is active.
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void refresh(), 2500);
    return () => clearInterval(t);
  }, [active, refresh]);

  // A fresh model just finished: trigger automatic ONNX download in TestPanel.
  const trainState = status?.train.state ?? null;
  useEffect(() => {
    if (trainState === "done" && prevState.current && prevState.current !== "done") {
      onModelReady();
    }
    prevState.current = trainState;
  }, [trainState, onModelReady]);

  async function startTraining() {
    setBusy(true);
    setClicked(Date.now());
    setErr(null);
    try {
      const manifest = await api<ExportManifest & { datasetName: string }>(
        `/api/export/${datasetId}?status=done`,
      );
      const next = await colabProcessJson<ColabTrainStatusResponse>(
        {
          action: "train",
          dataset_id: datasetId,
          epochs,
          imgsz: 640,
          base_model: "yolov8n.pt",
          data_yaml: manifest.dataYaml,
          entries: manifest.entries,
        },
        45_000,
      );
      setStatus(next);
    } catch (e) {
      setErr(e instanceof ColabError ? e.message : (e as Error).message);
      void refresh();
    }
    setBusy(false);
    setClicked(null);
  }

  async function stopTraining() {
    setStopping(true);
    setErr(null);
    try {
      const next = await colabProcessJson<ColabTrainStatusResponse>({
        action: "stop_train",
        dataset_id: datasetId,
      });
      setStatus(next);
    } catch (e) {
      setErr(e instanceof ColabError ? e.message : (e as Error).message);
      void refresh();
    }
    setStopping(false);
  }

  if (checking) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner /> Checking Google Colab Worker…
      </p>
    );
  }

  if (!configured) {
    return (
      <Alert variant="warning">
        <AlertTitle className="flex items-center gap-2">
          <Cloud className="size-4" aria-hidden />
          Connect Google Colab to train
        </AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-3">
          <span>
            Training now runs on your Google Colab GPU instead of your local machine. Run{" "}
            <code className="font-mono text-xs">colab_worker.ipynb</code> in Colab and paste the Cloudflare Tunnel URL + API Token in settings.
          </span>
          <Button asChild variant="outline" size="sm">
            <Link href="/admin/compute">Open Colab Compute Settings</Link>
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (!status && err) {
    return (
      <Alert variant="danger">
        <AlertTitle className="flex items-center gap-2">
          <WifiOff className="size-4" aria-hidden />
          Colab Worker unreachable
        </AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-3">
          <span>{err}</span>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => void refresh()}>
              <RefreshCw className="size-3.5" aria-hidden />
              Retry
            </Button>
            <Button asChild variant="ghost" size="sm">
              <Link href="/admin/compute">Colab Compute Settings</Link>
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-4 rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <h3 className="font-semibold">Train on Google Colab</h3>
          <p className="text-sm text-muted-foreground">
            Uses your labeled images in Google Drive ({doneImages ?? "…"} done images) and saves{" "}
            <code className="font-mono text-xs">best.onnx</code> to Drive <code className="font-mono text-xs">models/</code>.
          </p>
        </div>
        {status?.gpu && (
          <Badge variant={status.cuda_available ? "success" : "outline"} className="font-mono">
            <Cpu className="size-3" aria-hidden />
            {status.gpu}
          </Badge>
        )}
      </div>

      {active || busy ? (
        <ActiveRun
          train={active ? train : { state: "preparing" }}
          now={now}
          clicked={clicked}
          stopping={stopping}
          onStop={() => void stopTraining()}
        />
      ) : (
        <div className="flex flex-col gap-3">
          {train.state === "done" && (
            <Alert variant="success">
              <AlertDescription className="text-foreground">
                Trained on {train.images ?? "your"} images
                {train.mAP50 != null && <>, validation mAP50 {(train.mAP50 * 100).toFixed(0)}%</>}. The ONNX model is saved in Google Drive and loaded below.
                {(train.images ?? 0) < 100 && (
                  <span className="mt-1 block text-muted-foreground">
                    With under 100 images the score is measured on only a few photos, so the model can still be unsure on new ones.
                    Label more varied images and use Thorough (100 epochs) for stronger detections.
                  </span>
                )}
              </AlertDescription>
            </Alert>
          )}
          {train.state === "error" && (
            <Alert variant="danger">
              <AlertDescription className="whitespace-pre-wrap break-words font-mono text-xs">{train.message}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              Training length
              <select
                value={epochs}
                onChange={(e) => setEpochs(Number(e.target.value))}
                className="h-12 rounded-lg border border-input bg-background px-3 text-sm md:h-10"
              >
                {EPOCHS.map((n) => (
                  <option key={n} value={n}>
                    {n === 25 ? "Quick (25 epochs)" : n === 50 ? "Normal (50 epochs)" : "Thorough (100 epochs)"}
                  </option>
                ))}
              </select>
            </label>
            <Button size="lg" className="md:h-10" loading={busy} disabled={doneImages === 0} onClick={() => void startTraining()}>
              {!busy && <Dumbbell aria-hidden />}
              {busy ? "Sending to Colab…" : train.state === "done" ? "Train again" : "Train on Colab"}
            </Button>
          </div>
          {doneImages === 0 && <p className="text-sm text-muted-foreground">Mark some images done in the labeler first.</p>}
        </div>
      )}

      {err && (
        <Alert variant="danger">
          <AlertDescription>{err}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function ActiveRun({
  train,
  now,
  clicked,
  stopping,
  onStop,
}: {
  train: ColabTrainState;
  now: number;
  clicked: number | null;
  stopping: boolean;
  onStop: () => void;
}) {
  const started = train.startedAt ? Date.parse(train.startedAt) : clicked ?? now;
  const elapsed = now - started;
  const pct = overallPercent(train);
  const epochsDone = train.state === "training" ? train.epoch ?? 0 : 0;
  const perEpoch = epochsDone > 1 ? (now - started) / Math.max(1, epochsDone + 0.5) : null;
  const eta = perEpoch && train.epochs ? perEpoch * (train.epochs - epochsDone) : null;
  const headline =
    train.state === "preparing"
      ? train.total
        ? `Preparing Drive dataset (${train.prepared ?? 0} of ${train.total} files)`
        : "Preparing labeled dataset on Google Colab…"
      : train.state === "exporting"
        ? "Exporting best.onnx to Google Drive…"
        : epochsDone
          ? `Training: epoch ${epochsDone} of ${train.epochs}`
          : "Starting YOLOv8 trainer on Colab…";

  return (
    <div className="flex flex-col gap-4" aria-live="polite">
      <Steps state={train.state} />
      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-4">
          <span className="text-sm font-medium">{headline}</span>
          <span className="font-mono text-lg font-semibold tabular-nums">{Math.round(pct)}%</span>
        </div>
        {pct > 1 ? <Progress value={pct} aria-label="Training progress" className="h-3" /> : <Busy label="Training progress" className="h-3" />}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 font-mono text-xs tabular-nums text-muted-foreground">
          <span>
            {fmtDuration(elapsed)} elapsed{eta ? ` · about ${fmtDuration(eta)} left` : ""}
          </span>
          {train.mAP50 != null && <span>validation mAP50 {(train.mAP50 * 100).toFixed(0)}%</span>}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">Training continues in Colab even if you leave this page.</span>
        <Button variant="outline" size="lg" className="md:h-9" loading={stopping} onClick={onStop}>
          {!stopping && <Square aria-hidden />}
          Stop
        </Button>
      </div>
    </div>
  );
}
