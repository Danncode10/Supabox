import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { localFetch } from "@/lib/local/backend";
import { LOCAL_MODE, withLocalUser } from "@/lib/local/mode";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "./env";

/** Cookie-bound server client (RLS applies). Use in Server Components, Route Handlers, Server Actions. */
export async function createClient() {
  // Supabase auth compares session expiry to Date.now(); keep that out of prerendering.
  await connection();
  const cookieStore = await cookies();
  const client = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    ...(LOCAL_MODE && { global: { fetch: localFetch } }),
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
