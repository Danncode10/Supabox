import "server-only";
import type { AuthContext } from "./api";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type DeleteImagesResult =
  | { ok: true; deleted: Array<{ id: string; storagePath: string }>; objectsRemoved: number }
  | { ok: false; code: "delete_failed"; message: string };

/**
 * Delete image rows (annotations cascade) as the signed-in admin (RLS: images_admin_delete).
 * Physical image files live in Google Drive managed by the Colab Worker; callers receive the
 * deleted `storagePath` values so the client can ask `POST {colabUrl}/process` to remove them.
 * Caller must have verified admin (requireAdmin) before calling.
 */
export async function deleteImages(ctx: AuthContext, ids: string[]): Promise<DeleteImagesResult> {
  const { data, error } = await ctx.supabase.from("images").delete().in("id", ids).select("id, storage_path");
  if (error) return { ok: false, code: "delete_failed", message: error.message };
  const deleted = (data ?? []).map((r) => ({ id: r.id as string, storagePath: r.storage_path as string }));
  return { ok: true, deleted, objectsRemoved: 0 };
}
