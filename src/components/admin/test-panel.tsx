"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CameraOff, Cpu, FileUp, ImageUp, Maximize, Minimize, RefreshCw, SwitchCamera, Zap } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import {
  ColabError,
  colabProcessJson,
  fetchColabModelBuffer,
  type ColabModelMeta,
  type ColabTrainStatusResponse,
} from "@/lib/colab/client";
import { COLAB_CHANGE_EVENT, isColabConfigured } from "@/lib/colab/config";
import type { Detection } from "@/lib/yolo/detect";
import { contrastText, FALLBACK_COLOR } from "@/components/annotator/class-color";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { TestGuide } from "./test-guide";
import { TrainCard } from "./train-card";
import { drawDetections, YoloRunner } from "./yolo-runner";

type Cls = { name: string; color: string };
type ColabModelInfo = { available: true; path: string; bytes: number; updatedAt?: string; meta: ColabModelMeta | null } | { available: false };
type Source = { kind: "colab"; info: Extract<ColabModelInfo, { available: true }> } | { kind: "file"; name: string; bytes: number };
type Stats = { ms: number; fps: number; count: number; top: number };

export function TestPanel({ datasetId, doneImages }: { datasetId: string; datasetName: string; doneImages: number | null }) {
  const [classes, setClasses] = useState<Cls[]>([]);
  const [remote, setRemote] = useState<ColabModelInfo | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [runner, setRunner] = useState<YoloRunner | null>(null);
  const [loadingStage, setLoadingStage] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [confidence, setConfidence] = useState(0.25);
  const [mode, setMode] = useState<"photo" | "camera">("photo");
  const [names, setNames] = useState<string[] | null>(null);
  const confRef = useRef(confidence);
  useEffect(() => {
    confRef.current = confidence;
  }, [confidence]);

  const checkRemoteModel = useCallback(async () => {
    if (!isColabConfigured()) {
      setRemote({ available: false });
      return;
    }
    try {
      const res = await colabProcessJson<ColabTrainStatusResponse>({
        action: "train_status",
        dataset_id: datasetId,
      });
      if (res.model?.available && res.model.path) {
        setRemote({
          available: true,
          path: res.model.path,
          bytes: res.model.bytes ?? 0,
          updatedAt: res.model.updatedAt,
          meta: res.model.meta ?? null,
        });
      } else {
        setRemote({ available: false });
      }
    } catch {
      setRemote({ available: false });
    }
  }, [datasetId]);

  const onModelReady = useCallback(() => {
    setSource(null);
    setErr(null);
    setReloadNonce((n) => n + 1);
    void checkRemoteModel();
  }, [checkRemoteModel]);

  useEffect(() => {
    void createClient()
      .from("classes")
      .select("name, color, idx")
      .eq("dataset_id", datasetId)
      .order("idx")
      .then(({ data }) => setClasses((data ?? []).map((c) => ({ name: c.name as string, color: c.color as string }))));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void checkRemoteModel();
    const onChange = () => {
      setSource(null);
      setReloadNonce((n) => n + 1);
      void checkRemoteModel();
    };
    window.addEventListener(COLAB_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(COLAB_CHANGE_EVENT, onChange);
  }, [datasetId, checkRemoteModel]);

  const load = useCallback(async (bytes: ArrayBuffer, src: Source, imgsz?: number, isCancelled?: () => boolean) => {
    setLoadingStage("Starting ONNX Runtime in browser…");
    setErr(null);
    try {
      const next = await YoloRunner.create(bytes, imgsz ?? 640);
      if (isCancelled?.()) {
        await next.dispose();
        return;
      }
      setRunner(next);
      setSource(src);
      setNames(src.kind === "colab" ? src.info.meta?.names ?? null : null);
    } catch (e) {
      if (!isCancelled?.()) {
        setErr(`Could not load the model: ${(e as Error).message}`);
      }
    } finally {
      if (!isCancelled?.()) setLoadingStage(null);
    }
  }, []);

  // Auto-load the Colab / Google Drive model once it is found.
  useEffect(() => {
    if (!remote?.available || source) {
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    const isCancelled = () => cancelled;
    const expectedTotal = remote.bytes || 0;
    const fmtMb = (b: number) => (b / (1024 * 1024)).toFixed(1);
    void (async () => {
      setLoadingStage(
        expectedTotal
          ? `Downloading best.onnx from Google Drive (0.0 / ${fmtMb(expectedTotal)} MB)…`
          : "Downloading best.onnx from Google Drive…",
      );
      setErr(null);
      try {
        const buf = await fetchColabModelBuffer(remote.path, {
          expectedBytes: expectedTotal,
          updatedAt: remote.updatedAt,
          signal: controller.signal,
          onProgress: (loaded, total, viaProxy, meta) => {
            if (cancelled) return;
            if (meta?.fromCache) {
              setLoadingStage("Loaded cached best.onnx instantly…");
              return;
            }
            const denom = total || expectedTotal;
            const pct = denom > 0 ? ` · ${Math.min(100, Math.round((loaded / denom) * 100))}%` : "";
            const speed = meta && meta.mbps >= 0.05 ? ` · ${meta.mbps.toFixed(1)} MB/s` : "";
            const via = viaProxy ? " via relay" : "";
            setLoadingStage(
              denom > 0
                ? `Downloading best.onnx${via} (${fmtMb(loaded)} / ${fmtMb(denom)} MB${pct}${speed})…`
                : `Downloading best.onnx${via} (${fmtMb(loaded)} MB${speed})…`,
            );
          },
        });
        if (cancelled) return;
        await load(buf, { kind: "colab", info: remote }, remote.meta?.imgsz, isCancelled);
      } catch (e) {
        if (!cancelled) {
          setErr(e instanceof ColabError ? e.message : (e as Error).message || "Could not download the trained model from Colab Worker.");
          setLoadingStage(null);
        }
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [remote, source, reloadNonce, load]);

  useEffect(() => () => void runner?.dispose(), [runner]);

  const label = useCallback(
    (i: number) => {
      const name = names?.[i] ?? classes[i]?.name ?? `class ${i}`;
      const color = classes.find((c) => c.name === name)?.color ?? classes[i]?.color ?? FALLBACK_COLOR;
      return { name, color, text: contrastText(color) };
    },
    [names, classes],
  );

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle><h2>Model</h2></CardTitle>
          <CardAction><TestGuide hasModel={remote?.available === true} /></CardAction>
          <CardDescription>Train on your Google Colab GPU, then test the exported ONNX model in the browser on a photo or live camera.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {source && runner && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              <Badge variant="success" dot>Model ready</Badge>
              {source.kind === "file" && <span className="font-medium">{source.name}</span>}
              {source.kind === "colab" && <span className="font-mono text-xs text-muted-foreground">Drive models/{source.info.path}</span>}
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                {runner.backend === "webgpu" ? <Zap className="size-4 text-primary" aria-hidden /> : <Cpu className="size-4" aria-hidden />}
                {runner.backend === "webgpu" ? "GPU" : "CPU"}
              </span>
              {source.kind === "colab" && source.info.meta?.mAP50 != null && (
                <span className="text-muted-foreground">validation mAP50 {(source.info.meta.mAP50 * 100).toFixed(0)}%</span>
              )}
              {source.kind === "colab" && source.info.meta?.trainedAt && (
                <span className="text-muted-foreground">trained {source.info.meta.trainedAt.slice(0, 16).replace("T", " ")}</span>
              )}
            </div>
          )}
          {loadingStage && <p className="text-sm text-muted-foreground" aria-live="polite">{loadingStage}</p>}

          <TrainCard datasetId={datasetId} doneImages={doneImages} onModelReady={onModelReady} />

          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="lg" className="md:h-9" onClick={onModelReady}>
              <RefreshCw aria-hidden />
              Reload Drive model
            </Button>
            <Button asChild variant="ghost" size="lg" className="md:h-9">
              <label>
                <FileUp aria-hidden />
                {source ? "Use another .onnx file" : "Load a .onnx file"}
                <input
                  type="file"
                  accept=".onnx"
                  className="sr-only"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) await load(await f.arrayBuffer(), { kind: "file", name: f.name, bytes: f.size });
                  }}
                />
              </label>
            </Button>
          </div>

          {err && (
            <Alert variant="danger">
              <AlertDescription>{err}</AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>

      <div className="flex flex-col gap-2">
        <label htmlFor="conf" className="flex items-baseline justify-between text-sm font-medium">
          Confidence threshold
          <span className="font-mono text-xs tabular-nums text-muted-foreground">{Math.round(confidence * 100)}%</span>
        </label>
        <input
          id="conf"
          type="range"
          min={0.05}
          max={0.95}
          step={0.05}
          value={confidence}
          onChange={(e) => setConfidence(Number(e.target.value))}
          className="h-12 w-full accent-primary md:h-6"
        />
      </div>

      <Tabs value={mode} onValueChange={(v) => setMode(v as "photo" | "camera")} className="gap-4">
        <TabsList aria-label="Test with">
          <TabsTrigger value="photo"><ImageUp aria-hidden />Photo</TabsTrigger>
          <TabsTrigger value="camera"><Camera aria-hidden />Live camera</TabsTrigger>
        </TabsList>
        <TabsContent value="photo">
          <PhotoTest runner={runner} confidence={confidence} label={label} />
        </TabsContent>
        <TabsContent value="camera">
          {mode === "camera" && <CameraTest runner={runner} confRef={confRef} label={label} />}
        </TabsContent>
      </Tabs>
    </div>
  );
}

type LabelFn = (i: number) => { name: string; color: string; text: string };

function Results({ dets, label, stats, confidence }: { dets: Detection[]; label: LabelFn; stats: Stats | null; confidence: number }) {
  const weak = stats && dets.length === 0 && stats.top >= 0.05;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm" aria-live="polite">
        {stats && (
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            {stats.ms.toFixed(0)} ms{stats.fps ? ` · ${stats.fps.toFixed(1)} fps` : ""} · {stats.count} found
          </span>
        )}
        {dets.slice(0, 12).map((d, i) => {
          const l = label(d.classIndex);
          return (
            <span key={i} className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-0.5 text-xs">
              <span className="size-2 rounded-full" style={{ background: l.color }} aria-hidden />
              {l.name} {(d.score * 100).toFixed(0)}%
            </span>
          );
        })}
      </div>
      {weak && (
        <Alert variant="warning">
          <AlertDescription>
            Nothing above {Math.round(confidence * 100)}%. The model&apos;s strongest guess is {Math.round(stats.top * 100)}%
            {stats.top < confidence ? `: drag the slider below ${Math.round(stats.top * 100)}% to see it` : ""}. A model this unsure needs more
            labeled images (aim for 100+ in different places and lighting) and a longer training run.
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function PhotoTest({ runner, confidence, label }: { runner: YoloRunner | null; confidence: number; label: LabelFn }) {
  const [img, setImg] = useState<{ el: HTMLImageElement; url: string } | null>(null);
  const [dets, setDets] = useState<Detection[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const overlay = useRef<HTMLCanvasElement>(null);

  useEffect(() => () => { if (img) URL.revokeObjectURL(img.url); }, [img]);

  useEffect(() => {
    if (!img || !runner) return;
    let live = true;
    void runner
      .detect(img.el, img.el.naturalWidth, img.el.naturalHeight, confidence)
      .then(({ detections, ms, top }) => {
        if (!live) return;
        setDets(detections);
        setStats({ ms, fps: 0, count: detections.length, top });
        if (overlay.current) drawDetections(overlay.current, img.el.naturalWidth, img.el.naturalHeight, detections, label);
      })
      .catch((e: Error) => live && setErr(e.message));
    return () => {
      live = false;
    };
  }, [img, runner, confidence, label]);

  async function pick(f: File | undefined) {
    if (!f) return;
    setErr(null);
    const url = URL.createObjectURL(f);
    const el = new Image();
    el.src = url;
    try {
      await el.decode();
      setImg({ el, url });
    } catch {
      URL.revokeObjectURL(url);
      setErr("This browser can't open that image. Try a JPEG or PNG.");
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Button asChild size="lg" className="w-full sm:w-auto" disabled={!runner}>
        <label className={cn(!runner && "pointer-events-none opacity-50")}>
          <ImageUp aria-hidden />
          {img ? "Try another photo" : "Upload or take a photo"}
          <input type="file" accept="image/*" className="sr-only" disabled={!runner} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
        </label>
      </Button>
      {!runner && <p className="text-sm text-muted-foreground">Load a model above first.</p>}
      {err && <Alert variant="danger"><AlertDescription>{err}</AlertDescription></Alert>}
      {img && (
        <>
          <Results dets={dets} label={label} stats={stats} confidence={confidence} />
          <div className="relative w-fit max-w-full overflow-hidden rounded-xl border border-border">
            {/* eslint-disable-next-line @next/next/no-img-element -- local blob preview */}
            <img src={img.url} alt="Test photo" className="block max-h-[70dvh] w-auto max-w-full" />
            <canvas ref={overlay} className="pointer-events-none absolute inset-0 size-full" aria-hidden />
          </div>
        </>
      )}
    </div>
  );
}

function LiveResults({ dets, label, stats }: { dets: Detection[]; label: LabelFn; stats: Stats | null }) {
  return (
    <div className="flex h-7 items-center gap-2 overflow-hidden whitespace-nowrap text-sm">
      {stats && (
        <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
          {stats.ms.toFixed(0)} ms · {stats.fps.toFixed(1)} fps · {stats.count} found · strongest {(stats.top * 100).toFixed(0)}%
        </span>
      )}
      {dets.slice(0, 12).map((d, i) => {
        const l = label(d.classIndex);
        return (
          <span key={i} className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border px-2.5 py-0.5 text-xs">
            <span className="size-2 rounded-full" style={{ background: l.color }} aria-hidden />
            {l.name} {(d.score * 100).toFixed(0)}%
          </span>
        );
      })}
    </div>
  );
}

function countByClass(dets: Detection[], label: LabelFn) {
  const counts = new Map<string, number>();
  for (const d of dets) {
    const name = label(d.classIndex).name.replace(/_/g, " ");
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts.size ? [...counts].map(([name, n]) => `${n} ${name}`).join(" · ") : "0 found";
}

function CameraTest({
  runner, confRef, label,
}: { runner: YoloRunner | null; confRef: React.RefObject<number>; label: LabelFn }) {
  const frame = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [on, setOn] = useState(false);
  const [facing, setFacing] = useState<"user" | "environment">("user");
  const [dets, setDets] = useState<Detection[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setOn(false);
  }, []);
  const unmounted = useRef(false);

  useEffect(() => {
    const onChange = () => setFull(document.fullscreenElement !== null && document.fullscreenElement === frame.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFull = useCallback(async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await frame.current?.requestFullscreen();
    } catch {
      setErr("This browser can't show the camera in full screen.");
    }
  }, []);

  const start = useCallback(async (face: "user" | "environment") => {
    setErr(null);
    stream.current?.getTracks().forEach((t) => t.stop());
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: face, width: { ideal: 1280 } }, audio: false });
      if (unmounted.current) {
        s.getTracks().forEach((t) => t.stop());
        return;
      }
      stream.current = s;
      if (video.current) {
        video.current.srcObject = s;
        await video.current.play();
      }
      setOn(true);
    } catch (e) {
      const name = (e as DOMException).name;
      setErr(
        name === "NotAllowedError"
          ? "Camera permission was blocked. Allow it in the browser's address bar, then try again."
          : !window.isSecureContext
            ? "Camera needs https or localhost."
            : `Could not start the camera (${name || (e as Error).message}).`,
      );
      setOn(false);
    }
  }, []);

  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      stop();
    };
  }, [stop]);

  useEffect(() => {
    if (!on || !runner) return;
    let raf = 0;
    let alive = true;
    let last = performance.now();
    let fps = 0;
    const tick = async () => {
      if (!alive) return;
      const v = video.current;
      if (v && v.readyState >= 2 && !runner.running) {
        try {
          const { detections, ms, top } = await runner.detect(v, v.videoWidth, v.videoHeight, confRef.current ?? 0.25);
          if (!alive) return;
          const now = performance.now();
          fps = fps ? fps * 0.8 + (1000 / (now - last)) * 0.2 : 1000 / (now - last);
          last = now;
          if (overlay.current) drawDetections(overlay.current, v.videoWidth, v.videoHeight, detections, label, facing === "user");
          setDets(detections);
          setStats({ ms, fps, count: detections.length, top });
        } catch (e) {
          setErr((e as Error).message);
          return;
        }
      }
      raf = requestAnimationFrame(() => void tick());
    };
    raf = requestAnimationFrame(() => void tick());
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [on, runner, label, confRef, facing]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        {on ? (
          <Button variant="outline" size="lg" onClick={stop}><CameraOff aria-hidden />Stop camera</Button>
        ) : (
          <Button size="lg" onClick={() => void start(facing)} disabled={!runner}><Camera aria-hidden />Start camera</Button>
        )}
        <Button
          variant="ghost"
          size="lg"
          onClick={() => {
            const next = facing === "user" ? "environment" : "user";
            setFacing(next);
            if (on) void start(next);
          }}
        >
          <SwitchCamera aria-hidden />
          {facing === "user" ? "Front camera" : "Back camera"}
        </Button>
        {on && (
          <Button variant="ghost" size="lg" onClick={() => void toggleFull()}><Maximize aria-hidden />Full screen</Button>
        )}
      </div>
      {!runner && <p className="text-sm text-muted-foreground">Load a model above first.</p>}
      {err && <Alert variant="danger"><AlertDescription>{err}</AlertDescription></Alert>}
      {on && <LiveResults dets={dets} label={label} stats={stats} />}
      <div
        ref={frame}
        onDoubleClick={() => void toggleFull()}
        className={cn(
          "relative overflow-hidden",
          full ? "size-full bg-black" : "w-fit max-w-full rounded-xl border border-border bg-muted",
          !on && "hidden",
        )}
      >
        <video ref={video} playsInline muted className={cn("block", full ? "size-full object-contain" : "max-h-[70dvh] w-auto max-w-full", facing === "user" && "-scale-x-100")} />
        <canvas ref={overlay} className="pointer-events-none absolute inset-0 size-full object-contain" aria-hidden />
        {full && (
          <>
            <p className="pointer-events-none absolute left-6 top-6 rounded-xl bg-black/70 px-6 py-3 text-5xl font-semibold tabular-nums text-white">
              {countByClass(dets, label)}
            </p>
            <p className="pointer-events-none absolute bottom-6 left-6 rounded-lg bg-black/70 px-4 py-2 text-xl text-white">Preview model</p>
            <Button variant="outline" size="lg" className="absolute bottom-6 right-6" onClick={() => void toggleFull()}>
              <Minimize aria-hidden />Exit full screen
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
