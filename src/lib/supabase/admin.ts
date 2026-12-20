import "server-only";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { localFetch } from "@/lib/local/backend";
import { LOCAL_MODE } from "@/lib/local/mode";
import { runWithWorkspace } from "@/lib/local/store";
import { COLAB_SESSION_COOKIE, ensureWorkspaceHydrated, WORKSPACE_COOKIE } from "@/lib/local/workspace";
import { SUPABASE_URL } from "./env";

/** Service-role client. BYPASSES RLS. Server-only; only call after verifying the caller is admin. */
export function createAdminClient() {
  if (LOCAL_MODE) {
    const scopedFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      let wsId: string | null = null;
      let colabRaw: string | null = null;
      try {
        const cookieStore = await cookies();
        wsId = cookieStore.get(WORKSPACE_COOKIE)?.value ?? null;
        colabRaw = cookieStore.get(COLAB_SESSION_COOKIE)?.value ?? null;
      } catch {
        // Called outside a request context
      }
      await ensureWorkspaceHydrated(wsId, colabRaw);
      return runWithWorkspace(wsId, () => localFetch(input, init));
    }) as typeof fetch;

    return createClient(SUPABASE_URL, "local", {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { fetch: scopedFetch },
    });
  }
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return createClient(SUPABASE_URL, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
