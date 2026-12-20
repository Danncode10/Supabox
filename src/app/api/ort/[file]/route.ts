import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";

const ALLOWED_FILES: Record<string, string> = {
  "ort-wasm-simd-threaded.wasm": "application/wasm",
  "ort-wasm-simd-threaded.mjs": "application/javascript; charset=utf-8",
  "ort-wasm-simd-threaded.jsep.wasm": "application/wasm",
  "ort-wasm-simd-threaded.jsep.mjs": "application/javascript; charset=utf-8",
  "ort-wasm-simd-threaded.jspi.wasm": "application/wasm",
  "ort-wasm-simd-threaded.jspi.mjs": "application/javascript; charset=utf-8",
  "ort-wasm-simd-threaded.asyncify.wasm": "application/wasm",
  "ort-wasm-simd-threaded.asyncify.mjs": "application/javascript; charset=utf-8",
};

const ORT_DIST_DIR = path.resolve(process.cwd(), "node_modules/onnxruntime-web/dist");

/** Serves onnxruntime-web WASM/MJS binaries same-origin so browsers and iframes never stall on cross-origin CDN workers. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ file: string }> },
) {
  const { file } = await context.params;
  const contentType = ALLOWED_FILES[file];
  if (!contentType) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const target = path.resolve(ORT_DIST_DIR, file);
  if (!target.startsWith(ORT_DIST_DIR + path.sep)) {
    return NextResponse.json({ error: "Invalid path" }, { status: 400 });
  }

  try {
    const bytes = await readFile(target);
    return new NextResponse(bytes, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  } catch {
    return NextResponse.json({ error: "Runtime file missing" }, { status: 404 });
  }
}
