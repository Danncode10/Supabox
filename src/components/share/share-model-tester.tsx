"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CameraOff, Cpu, FileUp, ImageUp, Maximize, Minimize, RefreshCw, SwitchCamera, Zap } from "lucide-react";
import type { Detection } from "@/lib/yolo/detect";
import { contrastText, FALLBACK_COLOR } from "@/components/annotator/class-color";
import { drawDetections, YoloRunner } from "@/components/admin/yolo-runner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { fetchSharedModelBuffer, type SharedModelInfo } from "./share-adapter";

type Cls = { name: string; color: string };
type Stats = { ms: number; fps: number; count: number; top: number };
type LabelFn = (i: number) => { name: string; color: string; text: string };

export function ShareModelTester({
  slug,
  datasetId,
  token,
  classes,
  model,
  onReloadRequest,
}: {
  slug: string;
  datasetId: string;
  token: string;
  classes: Cls[];
  model: SharedModelInfo;
  onReloadRequest?: () => void;
}) {
  const [runner, setRunner] = useState<YoloRunner | null>(null);
  const [sourceLabel, setSourceLabel] = useState<string | null>(null);
  const [names, setNames] = useState<string[] | null>(null);
  const [loadingStage, setLoadingStage] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confidence, setConfidence] = useState(0.25);
  const [mode, setMode] = useState<"photo" | "camera">("photo");
  const [reloadNonce, setReloadNonce] = useState(0);
  const confRef = useRef(confidence);
  useEffect(() => {
    confRef.current = confidence;
  }, [confidence]);

  const loadBuffer = useCallback(
    async (bytes: ArrayBuffer, labelText: string, metaNames: string[] | null, imgsz?: number, isCancelled?: () => boolean) => {
      setLoadingStage("Starting ONNX Runtime in browser…");
      setErr(null);
      try {
        const next = await YoloRunner.create(bytes, imgsz ?? 640);
        if (isCancelled?.()) {
          await next.dispose();
          return;
        }
        setRunner(next);
        setSourceLabel(labelText);
        setNames(metaNames);
      } catch (e) {
        if (!isCancelled?.()) {
          setErr(`Could not load the model: ${(e as Error).message}`);
        }
      } finally {
        if (!isCancelled?.()) setLoadingStage(null);
      }
    },
    [],
  );

  const [downloadPct, setDownloadPct] = useState<number | null>(null);
  const bypassCacheRef = useRef(false);

  useEffect(() => {
    if (!model.available) return;
    const controller = new AbortController();
    let cancelled = false;
    const expected = model.bytes ?? 0;
    const fmtMb = (b: number) => (b / (1024 * 1024)).toFixed(1);
    const bypass = bypassCacheRef.current;
    bypassCacheRef.current = false;

    void (async () => {
      setDownloadPct(0);
      setLoadingStage(
        expected ? `Downloading trained model (0.0 / ${fmtMb(expected)} MB)…` : "Downloading trained model…",
      );
      setErr(null);
      try {
        const { buffer, fromCache } = await fetchSharedModelBuffer({
          slug,
          datasetId,
          token,
          expectedBytes: expected,
          updatedAt: model.updatedAt,
          bypassCache: bypass,
          signal: controller.signal,
          onProgress: (loaded, total, meta) => {
            if (cancelled) return;
            if (meta?.fromCache) {
              setDownloadPct(100);
              setLoadingStage("Loaded cached model instantly…");
              return;
            }
            const denom = total || expected;
            const pct = denom > 0 ? Math.min(100, Math.round((loaded / denom) * 100)) : null;
            setDownloadPct(pct);
            const speed = meta && meta.mbps >= 0.05 ? ` · ${meta.mbps.toFixed(1)} MB/s` : "";
            setLoadingStage(
              denom > 0
                ? `Downloading trained model (${fmtMb(loaded)} / ${fmtMb(denom)} MB · ${pct ?? 0}%${speed})…`
                : `Downloading trained model (${fmtMb(loaded)} MB${speed})…`,
            );
          },
        });
        if (cancelled) return;
        setDownloadPct(null);
        await loadBuffer(
          buffer,
          fromCache ? "Shared trained model (cached)" : "Shared trained model",
          model.meta?.names ?? null,
          model.meta?.imgsz,
          () => cancelled,
        );
      } catch (e) {
        if (!cancelled) {
          setErr((e as Error).message || "Could not download the trained model.");
          setLoadingStage(null);
          setDownloadPct(null);
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [slug, datasetId, token, model, reloadNonce, loadBuffer]);

  useEffect(() => () => void runner?.dispose(), [runner]);

  const label = useCallback<LabelFn>(
    (i) => {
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
          <CardTitle className="text-base">Trained Model</CardTitle>
          <CardDescription>
            Runs locally in your browser using WebGPU or WebAssembly — your test photos and webcam feed never leave your device.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {runner && sourceLabel && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              <Badge variant="success" dot>Model ready</Badge>
              <span className="font-medium">{sourceLabel}</span>
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                {runner.backend === "webgpu" ? <Zap className="size-4 text-primary" aria-hidden /> : <Cpu className="size-4" aria-hidden />}
                {runner.backend === "webgpu" ? "GPU" : "CPU"}
              </span>
              {model.meta?.mAP50 != null && (
                <span className="text-muted-foreground">validation mAP50 {(model.meta.mAP50 * 100).toFixed(0)}%</span>
              )}
              {model.meta?.trainedAt && (
                <span className="text-muted-foreground">trained {model.meta.trainedAt.slice(0, 16).replace("T", " ")}</span>
              )}
            </div>
          )}

          {loadingStage && (
            <div className="flex flex-col gap-2" aria-live="polite">
              <p className="text-sm text-muted-foreground">{loadingStage}</p>
              {downloadPct !== null && (
                <Progress value={downloadPct} tone="primary" aria-label="Model download progress" className="max-w-md" />
              )}
            </div>
          )}

          {!model.available && !runner && !loadingStage && (
            <Alert variant="warning">
              <AlertDescription>
                No trained ONNX model is published for this dataset yet. Ask the owner to train a model first, or load a local <code>.onnx</code> file below.
              </AlertDescription>
            </Alert>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                bypassCacheRef.current = true;
                setReloadNonce((n) => n + 1);
                onReloadRequest?.();
              }}
            >
              <RefreshCw className="size-3.5" aria-hidden />
              Reload model
            </Button>
            <Button asChild variant="ghost" size="sm">
              <label className="cursor-pointer">
                <FileUp className="size-3.5" aria-hidden />
                Load local .onnx file
                <input
                  type="file"
                  accept=".onnx"
                  className="sr-only"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) await loadBuffer(await f.arrayBuffer(), f.name, null);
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
        <label htmlFor="share-conf" className="flex items-baseline justify-between text-sm font-medium">
          Confidence threshold
          <span className="font-mono text-xs tabular-nums text-muted-foreground">{Math.round(confidence * 100)}%</span>
        </label>
        <input
          id="share-conf"
          type="range"
          min={0.05}
          max={0.95}
          step={0.05}
          value={confidence}
          onChange={(e) => setConfidence(Number(e.target.value))}
          className="h-10 w-full accent-primary md:h-6"
        />
      </div>

      <Tabs value={mode} onValueChange={(v) => setMode(v as "photo" | "camera")} className="gap-4">
        <TabsList aria-label="Test mode">
          <TabsTrigger value="photo"><ImageUp aria-hidden />Photo</TabsTrigger>
          <TabsTrigger value="camera"><Camera aria-hidden />Live camera</TabsTrigger>
        </TabsList>
        <TabsContent value="photo">
          <GuestPhotoTest runner={runner} confidence={confidence} label={label} />
        </TabsContent>
        <TabsContent value="camera">
          {mode === "camera" && <GuestCameraTest runner={runner} confRef={confRef} label={label} />}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function GuestPhotoTest({ runner, confidence, label }: { runner: YoloRunner | null; confidence: number; label: LabelFn }) {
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
      setErr("Could not open that image. Try a JPEG or PNG.");
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Button asChild size="lg" className="w-full sm:w-auto" disabled={!runner}>
        <label className={cn("cursor-pointer", !runner && "pointer-events-none opacity-50")}>
          <ImageUp aria-hidden />
          {img ? "Try another photo" : "Upload or take a photo"}
          <input
            type="file"
            accept="image/*"
            className="sr-only"
            disabled={!runner}
            onChange={(e) => {
              void pick(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </label>
      </Button>
      {!runner && <p className="text-sm text-muted-foreground">Wait for the model to finish loading above.</p>}
      {err && <Alert variant="danger"><AlertDescription>{err}</AlertDescription></Alert>}
      {img && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm" aria-live="polite">
            {stats && (
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {stats.ms.toFixed(0)} ms · {stats.count} found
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

function GuestCameraTest({
  runner,
  confRef,
  label,
}: {
  runner: YoloRunner | null;
  confRef: React.RefObject<number>;
  label: LabelFn;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const unmounted = useRef(false);
  const [on, setOn] = useState(false);
  const [full, setFull] = useState(false);
  const [facing, setFacing] = useState<"user" | "environment">("user");
  const [dets, setDets] = useState<Detection[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setOn(false);
  }, []);

  useEffect(() => {
    const onChange = () => setFull(document.fullscreenElement !== null && document.fullscreenElement === frame.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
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
          ? "Camera permission was blocked. Allow it in your browser's address bar and try again."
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
          <Button
            variant="ghost"
            size="lg"
            onClick={() => {
              if (document.fullscreenElement) void document.exitFullscreen();
              else void frame.current?.requestFullscreen();
            }}
          >
            {full ? <Minimize aria-hidden /> : <Maximize aria-hidden />}
            {full ? "Exit full screen" : "Full screen"}
          </Button>
        )}
      </div>
      {!runner && <p className="text-sm text-muted-foreground">Wait for the model to finish loading above.</p>}
      {err && <Alert variant="danger"><AlertDescription>{err}</AlertDescription></Alert>}
      {on && (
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
      )}
      <div
        ref={frame}
        className={cn(
          "relative overflow-hidden",
          full ? "size-full bg-black" : "w-fit max-w-full rounded-xl border border-border bg-muted",
          !on && "hidden",
        )}
      >
        <video
          ref={video}
          playsInline
          muted
          className={cn("block", full ? "size-full object-contain" : "max-h-[70dvh] w-auto max-w-full", facing === "user" && "-scale-x-100")}
        />
        <canvas ref={overlay} className="pointer-events-none absolute inset-0 size-full object-contain" aria-hidden />
      </div>
    </div>
  );
}
