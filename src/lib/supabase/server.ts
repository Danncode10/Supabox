import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { localFetch } from "@/lib/local/backend";
import { LOCAL_MODE, withLocalUser } from "@/lib/local/mode";
import { runWithWorkspace } from "@/lib/local/store";
import { COLAB_SESSION_COOKIE, ensureWorkspaceHydrated, WORKSPACE_COOKIE } from "@/lib/local/workspace";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "./env";

/** Cookie-bound server client (RLS applies). Use in Server Components, Route Handlers, Server Actions. */
export async function createClient() {
  // Supabase auth compares session expiry to Date.now(); keep that out of prerendering.
  await connection();
  const cookieStore = await cookies();
  const wsId = cookieStore.get(WORKSPACE_COOKIE)?.value ?? null;
  const colabRaw = cookieStore.get(COLAB_SESSION_COOKIE)?.value ?? null;

  if (LOCAL_MODE) {
    await ensureWorkspaceHydrated(wsId, colabRaw);
  }

  const scopedLocalFetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    runWithWorkspace(wsId, () => localFetch(input, init))) as typeof fetch;

  const client = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    ...(LOCAL_MODE && { global: { fetch: scopedLocalFetch } }),
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll(list) {
        try {
          list.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // Called from a Server Component; proxy.ts refreshes the session instead.
        }
      },
    },
  });
  return LOCAL_MODE ? withLocalUser(client) : client;
}
