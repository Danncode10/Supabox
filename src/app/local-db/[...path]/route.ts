import { handleLocal } from "@/lib/local/backend";
import { LOCAL_MODE } from "@/lib/local/mode";
import { runInRequestWorkspace } from "@/lib/local/workspace";

/**
 * The browser's door to local/Drive fallback mode (active only when NEXT_PUBLIC_SUPABOX_LOCAL=1
 * or Supabase env vars are unset). Verifies same-origin when Origin is present, requires the
 * apikey header on mutating requests, and isolates state per browser workspace cookie on Vercel.
 */
async function handler(request: Request) {
  if (!LOCAL_MODE) return new Response("Not found", { status: 404 });

  const origin = request.headers.get("origin");
  if (origin) {
    const reqHost = (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "").split(",")[0].trim();
    try {
      const originHost = new URL(origin).host;
      if (reqHost && originHost !== reqHost) {
        return new Response("Cross-origin request blocked", { status: 403 });
      }
    } catch {
      return new Response("Invalid origin", { status: 403 });
    }
  }

  const read = request.method === "GET" || request.method === "HEAD";
  if (!read && !request.headers.get("apikey")) return new Response("Missing apikey", { status: 401 });
  return runInRequestWorkspace(request, () => handleLocal(request));
}

export { handler as GET, handler as HEAD, handler as POST, handler as PUT, handler as PATCH, handler as DELETE };
