import { LOCAL_MODE } from "@/lib/local/mode";
import { localFolders, openFolder, pickFolder } from "@/lib/local/folder";
import { fail, ok } from "@/lib/supabase/api";
import { localTrainingAllowed } from "@/lib/training";

/** Local mode only. No rate limit: the server only listens on this computer. */
function blocked(request: Request) {
  if (!LOCAL_MODE) return fail(404, "not_found", "Not found");
  if (!localTrainingAllowed(request)) return fail(403, "local_only", "Only on this computer");
  return null;
}

export async function GET(request: Request) {
  return blocked(request) ?? ok(await localFolders());
}

/** POST { path } opens that folder; POST { pick: true } asks with the Mac's folder window first. */
export async function POST(request: Request) {
  const no = blocked(request);
  if (no) return no;
  // Other websites cannot send JSON here without the browser asking us first.
  if (!(request.headers.get("content-type") ?? "").includes("application/json")) return fail(422, "invalid_body", "JSON required");
  const body = (await request.json().catch(() => null)) as { path?: unknown; pick?: unknown } | null;
  try {
    const dir = body?.pick === true ? await pickFolder() : typeof body?.path === "string" ? body.path.trim() : "";
    if (dir === null) return ok(await localFolders());
    if (!dir) return fail(422, "invalid_path", "Choose a folder");
    return ok(await openFolder(dir));
  } catch (e) {
    return fail(422, "folder_failed", (e as Error).message);
  }
}
