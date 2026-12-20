import { createBrowserClient } from "@supabase/ssr";
import { scheduleDriveDbSync } from "@/lib/colab/sync";
import { LOCAL_MODE, withLocalUser } from "@/lib/local/mode";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "./env";

const driveSyncFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (res.ok && method !== "GET" && method !== "HEAD") {
    scheduleDriveDbSync();
  }
  return res;
};

/** Browser client. In Drive/local mode, every write automatically syncs metadata & labels to Google Drive. */
export function createClient() {
  const client = createBrowserClient(
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
    LOCAL_MODE ? { global: { fetch: driveSyncFetch } } : undefined,
  );
  return LOCAL_MODE ? withLocalUser(client) : client;
}
