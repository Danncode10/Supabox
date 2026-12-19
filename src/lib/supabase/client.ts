import { createBrowserClient } from "@supabase/ssr";
import { LOCAL_MODE, withLocalUser } from "@/lib/local/mode";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "./env";

/** Browser client (RLS applies). Use in Client Components. */
export function createClient() {
  const client = createBrowserClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  return LOCAL_MODE ? withLocalUser(client) : client;
}
