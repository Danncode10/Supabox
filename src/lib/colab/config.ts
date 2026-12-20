"use client";

export interface ColabConfig {
  url: string;
  token: string;
}

const STORAGE_KEY = "supabox:colab-config:v1";
export const COLAB_CHANGE_EVENT = "supabox:colab-changed";

/**
 * Normalizes and validates a Colab Worker URL.
 * Allows https:// URLs (such as Cloudflare Tunnel URLs) and http://localhost / 127.0.0.1 for local testing.
 */
export function normalizeColabUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "Colab Worker URL is required." };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Enter a valid URL (for example, https://xxx.trycloudflare.com)." };
  }
  const isLocal = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal)) {
    return { ok: false, error: "Colab Worker URL must start with https:// (or http://localhost for local testing)." };
  }
  const normalized = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  return { ok: true, url: normalized };
}

let memoryConfig: ColabConfig | null = null;

export function getColabConfig(): ColabConfig {
  if (typeof window === "undefined") return { url: "", token: "" };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ColabConfig>;
      const cfg = {
        url: typeof parsed.url === "string" ? parsed.url : "",
        token: typeof parsed.token === "string" ? parsed.token : "",
      };
      memoryConfig = cfg;
      return cfg;
    }
  } catch {
    /* localStorage may be blocked in strict iframe contexts; fall back to in-memory config */
  }
  return memoryConfig ?? { url: "", token: "" };
}

export function isColabConfigured(cfg: ColabConfig = getColabConfig()): boolean {
  return Boolean(cfg.url.trim() && cfg.token.trim());
}

export function saveColabConfig(config: ColabConfig): void {
  if (typeof window === "undefined") return;
  const cleanUrl = config.url.trim().replace(/\/+$/, "");
  const cleanToken = config.token.trim();
  const next: ColabConfig = { url: cleanUrl, token: cleanToken };
  memoryConfig = next;
  try {
    if (!cleanUrl && !cleanToken) {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    /* ignore storage restrictions; memoryConfig preserves session state */
  }
  window.dispatchEvent(new CustomEvent(COLAB_CHANGE_EVENT, { detail: next }));
  if (!cleanUrl && !cleanToken) {
    void fetch("/api/colab-session", { method: "DELETE" }).catch(() => {});
  } else if (cleanUrl && cleanToken) {
    void fetch("/api/colab-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(next),
    }).catch(() => {});
  }
}

export function clearColabConfig(): void {
  saveColabConfig({ url: "", token: "" });
}
