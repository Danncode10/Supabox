"use client";

import { useEffect, useState } from "react";
import { FolderOpen } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LOCAL_MODE } from "@/lib/local/mode";
import type { LocalFolders } from "@/lib/local/folder";
import { api } from "./ui";

/** Local mode: choose which folder's datasets, labels and trained models are loaded. */
export function LocalFolder() {
  const [folders, setFolders] = useState<LocalFolders | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!LOCAL_MODE) return;
    api<LocalFolders>("/api/local-folder").then(setFolders, (e: Error) => setErr(e.message));
  }, []);
  if (!LOCAL_MODE) return null;

  async function open(body: { path: string } | { pick: true }) {
    setBusy(true);
    setErr(null);
    try {
      const next = await api<LocalFolders>("/api/local-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      // Full reload: every page and cached list belongs to the old folder.
      if (next.current !== folders?.current) location.reload();
      else setBusy(false);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="folder-h" className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 id="folder-h" className="text-sm font-semibold">Data folder</h2>
          <p className="break-all font-mono text-xs text-muted-foreground">{folders?.current ?? "Loading..."}</p>
        </div>
        <Button size="lg" className="md:h-10" loading={busy} onClick={() => void open({ pick: true })}>
          {!busy && <FolderOpen aria-hidden />}
          Choose folder
        </Button>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed.trim()) void open({ path: typed });
        }}
      >
        <Input aria-label="Folder path" placeholder="Or paste a folder path" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <Button type="submit" variant="outline" disabled={busy || !typed.trim()}>Open</Button>
      </form>
      {!!folders?.recent.length && (
        <ul className="flex flex-col gap-1" aria-label="Recent folders">
          {folders.recent.map((p) => (
            <li key={p}>
              <button type="button" disabled={busy} onClick={() => void open({ path: p })} className="break-all text-left font-mono text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                {p}
              </button>
            </li>
          ))}
        </ul>
      )}
      {err && <Alert variant="danger"><AlertDescription>{err}</AlertDescription></Alert>}
    </section>
  );
}
