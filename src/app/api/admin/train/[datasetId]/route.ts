import { fail, ok, requireAdmin } from "@/lib/supabase/api";
import { UUID_RE } from "@/lib/supabase/images";

export type TrainingStatus = {
  allowed: false;
  mode: "colab";
  message: string;
};

/**
 * Local machine training has been replaced by Google Colab GPU training via `POST {colabUrl}/process`.
 * Retained as a clean admin-checked stub so no local Python subprocesses are spawned on the web server.
 */
export async function GET(_request: Request, ctx: { params: Promise<{ datasetId: string }> }) {
  const auth = await requireAdmin();
  if (auth instanceof Response) return auth;
  const { datasetId } = await ctx.params;
  if (!UUID_RE.test(datasetId)) return fail(422, "invalid_dataset", "Invalid dataset id");
  return ok<TrainingStatus>({
    allowed: false,
    mode: "colab",
    message: "Training runs on your connected Google Colab Worker instead of this server.",
  });
}

export async function POST(_request: Request, ctx: { params: Promise<{ datasetId: string }> }) {
  const auth = await requireAdmin();
  if (auth instanceof Response) return auth;
  const { datasetId } = await ctx.params;
  if (!UUID_RE.test(datasetId)) return fail(422, "invalid_dataset", "Invalid dataset id");
  return fail(409, "colab_required", "Local training is disabled. Configure Colab Compute Settings to train on Google Colab.");
}
