import { LOCAL_API_PATH, LOCAL_MODE } from "@/lib/local/mode";

// In local mode the browser talks to this same app, and the server answers itself in-process
// (the host is never contacted there).
const localUrl = () => `${typeof window === "undefined" ? "http://localhost" : window.location.origin}${LOCAL_API_PATH}`;

export const SUPABASE_URL = LOCAL_MODE ? localUrl() : (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
export const SUPABASE_ANON_KEY = LOCAL_MODE ? "local" : (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "");
