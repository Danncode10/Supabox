import type { NextRequest } from "next/server";
import "@/lib/yolo-supabase";
import { getExportBackend } from "@/lib/yolo/backend";
import { buildExportManifest, type ExportStatusFilter } from "@/lib/yolo/build";
import type { ApiError } from "@/lib/types";

export const maxDuration = 60;

function fail(status: number, code: string, message: string): Response {
  const error: ApiError = { code, message };
  return Response.json({ data: null, error }, { status });
}

function parseNum(v: string | null): number | null {
  if (v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

/**
 * GET /api/export/[datasetId]
 * Returns a JSON YOLO export manifest (data.yaml, label .txt strings, and Google Drive input paths)
 * built from Supabase Postgres metadata. The client sends this manifest to `POST {colabUrl}/process`
 * (`action: "export"` or `"train"`) so Google Colab reads images straight from Drive.
 */
export async function GET(request: NextRequest, ctx: { params: Promise<{ datasetId: string }> }) {
  const { datasetId } = await ctx.params;
  const backend = await getExportBackend();
  if (!backend) return fail(501, "not_configured", "Export backend is not configured");

  const user = await backend.getCurrentUser();
  if (!user) return fail(401, "unauthenticated", "Sign in required");
  if (user.role !== "admin") return fail(403, "forbidden", "Admin only");

  const name = await backend.getDatasetName(datasetId);
  if (name === null) return fail(404, "not_found", "Dataset not found");

  const sp = request.nextUrl.searchParams;
  const statusParam = sp.get("status") || "done";
  if (statusParam !== "done" && statusParam !== "all") {
    return fail(422, "invalid_params", "status must be done or all");
  }
  const status: ExportStatusFilter = statusParam;
  const val = parseNum(sp.get("val"));
  const test = parseNum(sp.get("test"));
  const seed = parseNum(sp.get("seed"));
  if ([val, test, seed].some((n) => Number.isNaN(n))) return fail(422, "invalid_params", "Bad numeric parameter");
  const v = val ?? 0.2;
  const t = test ?? 0;
  if (v + t >= 1) return fail(422, "invalid_params", "val + test must be less than 1");

  const manifest = await buildExportManifest(datasetId, backend, {
    ratios: { train: 1 - v - t, val: v, test: t },
    seed: seed ?? undefined,
    status,
  });
  if (manifest.imageCount === 0) {
    return fail(409, "nothing_to_export", status === "done" ? "No images are marked done" : "No exportable images");
  }

  return Response.json({
    data: {
      ...manifest,
      datasetName: name,
    },
    error: null,
  });
}

/**
 * POST /api/export/[datasetId]
 * Marks the dataset as exported in Postgres after the Colab Worker finishes building the zip.
 */
export async function POST(_request: NextRequest, ctx: { params: Promise<{ datasetId: string }> }) {
  const { datasetId } = await ctx.params;
  const backend = await getExportBackend();
  if (!backend) return fail(501, "not_configured", "Export backend is not configured");

  const user = await backend.getCurrentUser();
  if (!user) return fail(401, "unauthenticated", "Sign in required");
  if (user.role !== "admin") return fail(403, "forbidden", "Admin only");

  const name = await backend.getDatasetName(datasetId);
  if (name === null) return fail(404, "not_found", "Dataset not found");

  await backend.markExported(datasetId);
  return Response.json({ data: { datasetId, exported: true }, error: null });
}
