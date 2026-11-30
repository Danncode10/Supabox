import "server-only";
import { createClient } from "@supabase/supabase-js";
import { localFetch } from "@/lib/local/backend";
import { LOCAL_MODE } from "@/lib/local/mode";
import { SUPABASE_URL } from "./env";

/** Service-role client. BYPASSES RLS. Server-only; only call after verifying the caller is admin. */
export function createAdminClient() {
  if (LOCAL_MODE) {
    return createClient(SUPABASE_URL, "local", {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { fetch: localFetch },
    });
  }
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return createClient(SUPABASE_URL, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
