import { statfs } from "node:fs/promises";
import { LOCAL_MODE } from "@/lib/local/mode";
import { dataRoot } from "@/lib/local/store";
import { fail, ok, requireAdmin } from "@/lib/supabase/api";
import { FREE_TIER, type StorageUsage } from "@/lib/types";

/** GET -> ApiResult<StorageUsage> (admin only; storage_usage() RPC is admin-checked in SQL). */
export async function GET() {
  const ctx = await requireAdmin();
  if (ctx instanceof Response) return ctx;
  const { data, error } = await ctx.supabase.rpc("storage_usage");
  if (error) return fail(500, "usage_failed", error.message);
  const u = data as { storageBytes: number; dbBytes: number; imageCount: number; boxCount: number };
  const usage: StorageUsage = {
    storageBytes: Number(u.storageBytes),
    storageLimitBytes: FREE_TIER.storageBytes,
    dbBytes: Number(u.dbBytes),
    dbLimitBytes: FREE_TIER.dbBytes,
    imageCount: Number(u.imageCount),
    boxCount: Number(u.boxCount),
  };
  if (LOCAL_MODE) {
    // The limit is this computer's free space, not the Supabase free tier.
    const disk = await statfs(dataRoot()).catch(() => null);
    const free = disk ? disk.bavail * disk.bsize : FREE_TIER.storageBytes;
    usage.storageLimitBytes = usage.storageBytes + free;
    usage.dbLimitBytes = usage.dbBytes + free;
    usage.localFolder = dataRoot();
  }
  return ok(usage);
}
