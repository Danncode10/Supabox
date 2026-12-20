import { fail, ok, requireAdmin } from "@/lib/supabase/api";
import { UUID_RE } from "@/lib/supabase/images";

export type LocalModelMeta = {
  names?: string[];
  imgsz?: number;
  baseModel?: string;
  epochs?: number;
  device?: string;
  trainedAt?: string;
  mAP50?: number | null;
  mAP50_95?: number | null;
};

export type LocalModelStatus =
  | { available: false }
  | { available: true; bytes: number; updatedAt: string; meta: LocalModelMeta | null };

/**
 * Trained ONNX models now live in Google Drive under `/content/drive/MyDrive/Colab/supabox/models/<datasetId>/`
 * and are served by the Colab Worker (`GET {colabUrl}/files/models/...`).
 */
export async function GET(_request: Request, ctx: { params: Promise<{ datasetId: string }> }) {
  const auth = await requireAdmin();
  if (auth instanceof Response) return auth;
  const { datasetId } = await ctx.params;
  if (!UUID_RE.test(datasetId)) return fail(422, "invalid_dataset", "Invalid dataset id");
  return ok<LocalModelStatus>({ available: false });
}
