import { fail, ok, requireAdmin } from "@/lib/supabase/api";
import { UUID_RE } from "@/lib/supabase/images";

export type DeleteDatasetResult = { datasetId: string; imagesRemoved: number; objectsRemoved: number };

/**
 * DELETE -> ApiResult<DeleteDatasetResult>
 * Permanently deletes a dataset from Postgres: images (annotations cascade), then the dataset row
 * (classes cascade). Images go before the dataset because annotations.class_id is ON DELETE RESTRICT.
 * Physical files stored in Google Drive are removed by the client via `POST {colabUrl}/process`.
 */
export async function DELETE(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin();
  if (auth instanceof Response) return auth;
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return fail(422, "invalid_dataset", "Invalid dataset id");

  const { data: ds, error: dsErr } = await auth.supabase.from("datasets").select("id").eq("id", id).maybeSingle();
  if (dsErr) return fail(500, "delete_failed", dsErr.message);
  if (!ds) return fail(404, "not_found", "Dataset not found");

  const { data: imgs, error: imgErr } = await auth.supabase.from("images").delete().eq("dataset_id", id).select("storage_path");
  if (imgErr) return fail(500, "delete_failed", imgErr.message);
  const { error: delErr } = await auth.supabase.from("datasets").delete().eq("id", id);
  if (delErr) return fail(500, "delete_failed", `Images deleted, but the dataset row was not: ${delErr.message}`);

  return ok<DeleteDatasetResult>({ datasetId: id, imagesRemoved: imgs?.length ?? 0, objectsRemoved: 0 });
}
