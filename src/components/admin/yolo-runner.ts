"use client";

import type { InferenceSession, Tensor } from "onnxruntime-web";
import { decodeYolov8, letterbox, toChw, topScore, type Detection } from "@/lib/yolo/detect";

// Serve WASM/MJS binaries same-origin from /api/ort/ so Safari and iframe environments
// never stall on cross-origin CDN workers or SharedArrayBuffer restrictions.
const WASM_PATHS = "/api/ort/";

export type Backend = "webgpu" | "wasm";

type Ort = typeof import("onnxruntime-web");

let ortWebgpuPromise: Promise<Ort> | null = null;
let ortWasmPromise: Promise<Ort> | null = null;

function configureOrtEnv(ort: Ort) {
  ort.env.wasm.wasmPaths = WASM_PATHS;
  // Single-threaded in-main-thread WASM works everywhere (including non-COOP/COEP iframes & Safari).
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
}

function loadOrtWebgpu(): Promise<Ort> {
  ortWebgpuPromise ??= import("onnxruntime-web/webgpu").then((mod) => {
    const ort = mod as unknown as Ort;
    configureOrtEnv(ort);
    return ort;
  });
  return ortWebgpuPromise;
}

function loadOrtWasm(): Promise<Ort> {
  ortWasmPromise ??= import("onnxruntime-web/wasm").then((mod) => {
    const ort = mod as unknown as Ort;
    configureOrtEnv(ort);
    return ort;
  });
  return ortWasmPromise;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** A loaded YOLOv8 ONNX model running on this device: WebGPU when available, WASM otherwise. */
export class YoloRunner {
  private busy = false;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  private constructor(
    private readonly ort: Ort,
    private readonly session: InferenceSession,
    readonly backend: Backend,
    readonly size: number,
  ) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = size;
    this.canvas.height = size;
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true })!;
  }

  static async create(model: ArrayBuffer, size = 640): Promise<YoloRunner> {
    const raw = new Uint8Array(model);

    // 1. Try WebGPU first if available, with a strict timeout so stalled adapters fall back to WASM cleanly.
    if (typeof navigator !== "undefined" && "gpu" in navigator) {
      try {
        const ort = await withTimeout(loadOrtWebgpu(), 10_000, "WebGPU runtime load");
        // Clone the buffer before passing so a failed WebGPU attempt cannot detach the buffer needed by WASM.
        const s = await withTimeout(
          ort.InferenceSession.create(raw.slice(), {
            executionProviders: ["webgpu"],
            graphOptimizationLevel: "all",
          }),
          8_000,
          "WebGPU session init",
        );
        return new YoloRunner(ort, s, "webgpu", size);
      } catch {
        // No usable adapter, unsupported op, or stalled WebGPU init: fall through to WASM.
      }
    }

    // 2. Reliable single-threaded WASM fallback served same-origin from /api/ort/.
    try {
      const ort = await withTimeout(loadOrtWasm(), 20_000, "WASM runtime load");
      const s = await withTimeout(
        ort.InferenceSession.create(raw.slice(), {
          executionProviders: ["wasm"],
          graphOptimizationLevel: "all",
        }),
        30_000,
        "WASM session init",
      );
      return new YoloRunner(ort, s, "wasm", size);
    } catch (e) {
      const magic = Array.from(raw.slice(0, 8))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join(" ");
      throw new Error(`${(e as Error).message} (${(raw.byteLength / (1024 * 1024)).toFixed(2)} MB, head: ${magic})`);
    }
  }

  /** True while a frame is in flight; live video skips frames instead of queueing them. */
  get running() {
    return this.busy;
  }

  async detect(
    source: CanvasImageSource,
    srcW: number,
    srcH: number,
    confidence: number,
  ): Promise<{ detections: Detection[]; ms: number; top: number }> {
    this.busy = true;
    const t0 = performance.now();
    try {
      const box = letterbox(srcW, srcH, this.size);
      this.ctx.fillStyle = "rgb(114,114,114)"; // Ultralytics letterbox gray
      this.ctx.fillRect(0, 0, this.size, this.size);
      this.ctx.drawImage(source, box.padX, box.padY, srcW * box.scale, srcH * box.scale);
      const pixels = this.ctx.getImageData(0, 0, this.size, this.size).data;
      const input = new this.ort.Tensor("float32", toChw(pixels, this.size), [1, 3, this.size, this.size]);
      const out = await this.session.run({ [this.session.inputNames[0]]: input });
      const t: Tensor = out[this.session.outputNames[0]];
      const data = (await t.getData(true)) as Float32Array; // release GPU-resident output so each frame doesn't leak
      const detections = decodeYolov8(data, { dims: t.dims, box, srcW, srcH, confidence });
      return { detections, ms: performance.now() - t0, top: topScore(data, t.dims) };
    } finally {
      this.busy = false;
    }
  }

  async dispose() {
    await this.session.release();
  }
}

/** Draws detections over a canvas sized to the source's pixel dimensions. */
export function drawDetections(
  canvas: HTMLCanvasElement,
  srcW: number,
  srcH: number,
  dets: Detection[],
  label: (classIndex: number) => { name: string; color: string; text: string },
  mirror = false,
) {
  if (canvas.width !== srcW) canvas.width = srcW;
  if (canvas.height !== srcH) canvas.height = srcH;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, srcW, srcH);
  const line = Math.max(2, Math.round(Math.max(srcW, srcH) / 400));
  const font = Math.max(12, Math.round(Math.max(srcW, srcH) / 50));
  ctx.lineWidth = line;
  ctx.font = `600 ${font}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textBaseline = "top";
  for (const raw of dets) {
    // Mirrored video (front camera): flip the box, keep the text readable.
    const d = mirror ? { ...raw, x: srcW - raw.x - raw.w } : raw;
    const { name, color, text } = label(d.classIndex);
    ctx.strokeStyle = color;
    ctx.strokeRect(d.x, d.y, d.w, d.h);
    const tag = `${name} ${(d.score * 100).toFixed(0)}%`;
    const tw = ctx.measureText(tag).width + font * 0.6;
    const th = font * 1.4;
    const ty = d.y - th >= 0 ? d.y - th : d.y;
    ctx.fillStyle = color;
    ctx.fillRect(d.x - line / 2, ty, tw, th);
    ctx.fillStyle = text;
    ctx.fillText(tag, d.x + font * 0.3, ty + font * 0.2);
  }
}
