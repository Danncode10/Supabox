import { LOCAL_MODE } from "@/lib/local/mode";
import { change, getDb, TABLES, type Db, type Row } from "@/lib/local/store";
import { runInRequestWorkspace } from "@/lib/local/workspace";

function checkOrigin(request: Request): Response | null {
  const origin = request.headers.get("origin");
  if (!origin) return null;
  const reqHost = (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "").split(",")[0].trim();
  try {
    const originHost = new URL(origin).host;
    if (reqHost && originHost !== reqHost) {
      return Response.json({ data: null, error: { code: "forbidden", message: "Cross-origin request blocked" } }, { status: 403 });
    }
  } catch {
    return Response.json({ data: null, error: { code: "forbidden", message: "Invalid origin" } }, { status: 403 });
  }
  return null;
}

/**
 * GET /api/local-sync -> returns the caller's isolated Supabox metadata snapshot (`supabox.json`)
 * so the browser can back it up to Google Drive via their Colab Worker.
 */
export async function GET(request: Request) {
  if (!LOCAL_MODE) {
    return Response.json({ data: null, error: { code: "not_found", message: "Only available in Drive/local mode" } }, { status: 404 });
  }
  const blocked = checkOrigin(request);
  if (blocked) return blocked;
  return runInRequestWorkspace(request, () => Response.json({ data: getDb(), error: null }));
}

/**
 * POST /api/local-sync -> hydrates the caller's isolated metadata store from a `supabox.json`
 * snapshot fetched from their Google Drive (`/content/drive/MyDrive/Colab/supabox/supabox.json`).
 */
export async function POST(request: Request) {
  if (!LOCAL_MODE) {
    return Response.json({ data: null, error: { code: "not_found", message: "Only available in Drive/local mode" } }, { status: 404 });
  }
  const blocked = checkOrigin(request);
  if (blocked) return blocked;

  const body = (await request.json().catch(() => null)) as { db?: Partial<Db> } | null;
  const incoming = body?.db;
  if (!incoming || typeof incoming !== "object") {
    return Response.json({ data: null, error: { code: "invalid_body", message: "db object is required" } }, { status: 422 });
  }

  for (const t of TABLES) {
    if (incoming[t] !== undefined && !Array.isArray(incoming[t])) {
      return Response.json({ data: null, error: { code: "invalid_table", message: `${t} must be an array` } }, { status: 422 });
    }
  }

  const hydrated = await runInRequestWorkspace(request, () =>
    change((db) => {
      for (const t of TABLES) {
        if (t === "profiles") {
          if (Array.isArray(incoming.profiles) && incoming.profiles.length > 0) {
            db.profiles = incoming.profiles as Row[];
          }
          continue;
        }
        if (Array.isArray(incoming[t])) {
          db[t] = incoming[t] as Row[];
        }
      }
      if (incoming.folders && typeof incoming.folders === "object" && !Array.isArray(incoming.folders)) {
        db.folders = { ...(incoming.folders as Record<string, string>) };
      }
      return {
        datasets: db.datasets.length,
        classes: db.classes.length,
        images: db.images.length,
        annotations: db.annotations.length,
      };
    }),
  );

  return Response.json({ data: hydrated, error: null });
}
