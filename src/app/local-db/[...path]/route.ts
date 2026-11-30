import { handleLocal } from "@/lib/local/backend";
import { LOCAL_MODE } from "@/lib/local/mode";

const LOCALHOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/**
 * The browser's door to local mode. No rate limit: the server only listens on this computer.
 * The Host check stops other websites from reaching it through a look-alike domain, and any
 * request that can change data must carry the apikey header, which other sites cannot send.
 */
async function handler(request: Request) {
  if (!LOCAL_MODE) return new Response("Not found", { status: 404 });
  if (!LOCALHOST.test(request.headers.get("host") ?? "")) return new Response("Local only", { status: 403 });
  const read = request.method === "GET" || request.method === "HEAD";
  if (!read && !request.headers.get("apikey")) return new Response("Missing apikey", { status: 401 });
  return handleLocal(request);
}

export { handler as GET, handler as HEAD, handler as POST, handler as PUT, handler as PATCH, handler as DELETE };
