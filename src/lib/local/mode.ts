/**
 * Local mode (`npm run dev:local`): everything is saved in a folder on this computer instead of
 * Supabase. No account, no internet, no Docker. Set by scripts/dev-local.mjs; off everywhere else.
 */
export const LOCAL_MODE =
  process.env.NEXT_PUBLIC_SUPABOX_LOCAL === "1" ||
  !process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ||
  !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

/** Path the local backend answers on, shaped like a Supabase project URL. */
export const LOCAL_API_PATH = "/local-db";

/** The only user in local mode. */
export const LOCAL_USER = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "local@supabox",
  aud: "authenticated",
  role: "authenticated",
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-01-01T00:00:00.000Z",
} as const;

/**
 * Give a Supabase client the local user, so the app's own getUser()/getSession() checks pass
 * without a login. Only called in local mode.
 */
export function withLocalUser<T extends { auth: object }>(client: T): T {
  const session = { access_token: "local", refresh_token: "local", token_type: "bearer", expires_in: 86400, user: LOCAL_USER };
  Object.assign(client.auth, {
    getUser: async () => ({ data: { user: LOCAL_USER }, error: null }),
    getSession: async () => ({ data: { session }, error: null }),
    signOut: async () => ({ error: null }),
  });
  return client;
}
