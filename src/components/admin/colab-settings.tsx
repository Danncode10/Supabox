"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  Cloud,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  FolderOpen,
  HardDrive,
  Link2,
  RefreshCw,
  Server,
  Trash2,
  Wifi,
  WifiOff,
} from "lucide-react";
import {
  checkColabHealth,
  ColabError,
  fetchColabFileBlob,
  listColabFiles,
  type ColabFileCategory,
  type ColabFileEntry,
  type ColabFilesResponse,
  type ColabHealthResponse,
} from "@/lib/colab/client";
import {
  clearColabConfig,
  COLAB_CHANGE_EVENT,
  getColabConfig,
  normalizeColabUrl,
  saveColabConfig,
} from "@/lib/colab/config";
import {
  DRIVE_SYNC_EVENT,
  pullDbFromDrive,
  pushDbToDrive,
  type DriveSyncSummary,
} from "@/lib/colab/sync";
import { LOCAL_MODE } from "@/lib/local/mode";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { fmtBytes } from "./ui";

type ConnState =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "online"; health: ColabHealthResponse }
  | { kind: "offline"; message: string };

/**
 * Colab Compute Settings panel: download the Colab notebook, configure Cloudflare Tunnel URL +
 * Bearer API Token, persist to localStorage, test GET {colabUrl}/health, and sync datasets/labels
 * with Google Drive.
 */
export function ColabComputeSettings({ compact = false }: { compact?: boolean }) {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [conn, setConn] = useState<ConnState>({ kind: "idle" });
  const [formErr, setFormErr] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  useEffect(() => {
    const sync = () => {
      const cfg = getColabConfig();
      setUrl(cfg.url);
      setToken(cfg.token);
    };
    sync();
    window.addEventListener(COLAB_CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(COLAB_CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const formatSyncSummary = useCallback((summary: DriveSyncSummary) => {
    if (summary.direction === "pulled") {
      return `Loaded from Google Drive: ${summary.datasets} dataset${summary.datasets === 1 ? "" : "s"}, ${summary.images} images, ${summary.annotations} boxes.`;
    }
    if (summary.direction === "pushed") {
      const files = summary.labelFilesWritten ?? 0;
      return `Saved to Google Drive: ${summary.datasets} dataset${summary.datasets === 1 ? "" : "s"}, ${summary.images} images, ${summary.annotations} boxes (${files} YOLO label files).`;
    }
    return "Google Drive is ready. New datasets, images, and labels will sync automatically.";
  }, []);

  const runHealthCheck = useCallback(
    async (overrideUrl?: string, overrideToken?: string) => {
      const targetUrl = (overrideUrl ?? url).trim();
      const targetToken = (overrideToken ?? token).trim();
      const check = normalizeColabUrl(targetUrl);
      if (!check.ok) {
        setConn({ kind: "offline", message: check.error });
        return;
      }
      setFormErr(null);
      setConn({ kind: "testing" });
      try {
        const health = await checkColabHealth({ url: check.url, token: targetToken });
        if (targetToken && health.authenticated === false) {
          setConn({ kind: "offline", message: "Worker is reachable, but the API token was not accepted." });
          return;
        }
        setConn({ kind: "online", health });

        if (LOCAL_MODE && targetToken) {
          setSyncing(true);
          try {
            const summary = await pullDbFromDrive({ url: check.url, token: targetToken });
            if (summary) {
              setSyncNotice(formatSyncSummary(summary));
              if (summary.direction === "pulled") {
                router.refresh();
              }
            }
          } catch {
            // Worker might be running an older colab_worker.py without db_load yet
          } finally {
            setSyncing(false);
          }
        }
      } catch (e) {
        const msg = e instanceof ColabError ? e.message : (e as Error).message;
        setConn({ kind: "offline", message: msg });
      }
    },
    [url, token, formatSyncSummary, router],
  );

  async function handleManualSync() {
    const check = normalizeColabUrl(url);
    if (!check.ok || !token.trim()) {
      setFormErr("Enter both Colab Worker URL and API Token before syncing Google Drive.");
      return;
    }
    setSyncing(true);
    setFormErr(null);
    try {
      const pulled = await pullDbFromDrive({ url: check.url, token: token.trim() });
      if (pulled && pulled.direction === "pulled") {
        setSyncNotice(formatSyncSummary(pulled));
        router.refresh();
      } else {
        const pushed = await pushDbToDrive({ url: check.url, token: token.trim() });
        if (pushed) setSyncNotice(formatSyncSummary(pushed));
      }
    } catch (e) {
      setFormErr(e instanceof ColabError ? e.message : (e as Error).message);
    } finally {
      setSyncing(false);
    }
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setFormErr(null);
    if (url.trim()) {
      const checked = normalizeColabUrl(url);
      if (!checked.ok) {
        setFormErr(checked.error);
        return;
      }
      saveColabConfig({ url: checked.url, token: token.trim() });
      setUrl(checked.url);
    } else {
      clearColabConfig();
    }
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2000);
    if (url.trim()) {
      void runHealthCheck(url.trim(), token.trim());
    } else {
      setConn({ kind: "idle" });
      setSyncNotice(null);
    }
  }

  function handleClear() {
    clearColabConfig();
    setUrl("");
    setToken("");
    setFormErr(null);
    setSyncNotice(null);
    setConn({ kind: "idle" });
  }

  const badge =
    conn.kind === "online" ? (
      <Badge variant="success" dot>
        Connected{conn.health.latencyMs != null ? ` · ${conn.health.latencyMs}ms` : ""}
      </Badge>
    ) : conn.kind === "offline" ? (
      <Badge variant="danger" dot>
        Disconnected
      </Badge>
    ) : conn.kind === "testing" ? (
      <Badge variant="info" dot>
        Testing…
      </Badge>
    ) : url.trim() && token.trim() ? (
      <Badge variant="outline" dot>
        Saved
      </Badge>
    ) : (
      <Badge variant="warning" dot>
        Not configured
      </Badge>
    );

  return (
    <Card aria-labelledby="colab-settings-h" className={cn(compact && "border-border")}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Cloud className="size-4 text-primary" aria-hidden />
          <h2 id="colab-settings-h">Colab Compute Settings</h2>
        </CardTitle>
        <CardAction>{badge}</CardAction>
        <CardDescription>
          Connect Supabox to Google Colab for GPU training and automatic Google Drive storage of your images, YOLO labels, exports, and models.
        </CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-background/60 p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-foreground">Quick start — launch your Colab worker</span>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <a href="/api/colab-notebook" download="colab_worker.ipynb">
                  <FileCode2 className="size-3.5" aria-hidden />
                  Download colab_worker.ipynb
                </a>
              </Button>
              <Button variant="ghost" size="sm" asChild>
                <a href="https://colab.research.google.com/" target="_blank" rel="noopener noreferrer">
                  Open Google Colab
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>
              </Button>
            </div>
          </div>
          <ol className="list-decimal space-y-1 pl-4 text-muted-foreground">
            <li>
              Upload <code className="font-mono text-foreground">colab_worker.ipynb</code> to Google Colab (or reopen your saved copy in Drive) and choose{" "}
              <strong className="font-medium text-foreground">Runtime → Change runtime type → T4 GPU</strong>.
            </li>
            <li>Run all cells to mount Google Drive and start the Cloudflare Tunnel.</li>
            <li>
              Paste the printed <strong className="font-medium text-foreground">Colab Worker URL</strong> and{" "}
              <strong className="font-medium text-foreground">API Token</strong> below — previous datasets and labels in Drive load automatically.
            </li>
            <li>
              <strong className="font-medium text-warning">When finished:</strong> click{" "}
              <strong className="font-medium text-foreground">Runtime → Disconnect and delete runtime</strong> in Colab to save GPU quota and close the tunnel.
            </li>
          </ol>
        </div>

        <form onSubmit={handleSave} className="flex flex-col gap-4">
          <div className={cn("grid gap-4", !compact && "md:grid-cols-2")}>
            <Field
              label="Colab Worker URL"
              htmlFor="colab-worker-url"
              hint="Paste the https://xxx.trycloudflare.com URL printed by colab_worker.ipynb."
            >
              <Input
                id="colab-worker-url"
                type="url"
                placeholder="https://example.trycloudflare.com"
                autoComplete="off"
                spellCheck={false}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </Field>

            <Field
              label="API Token"
              htmlFor="colab-api-token"
              hint="Bearer secret printed by the Colab notebook (stored locally in this browser)."
            >
              <div className="relative flex items-center">
                <Input
                  id="colab-api-token"
                  type={showToken ? "text" : "password"}
                  placeholder="Paste Bearer API token"
                  autoComplete="off"
                  spellCheck={false}
                  className="pr-11 font-mono text-xs"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="absolute right-1.5"
                  aria-label={showToken ? "Hide API token" : "Show API token"}
                  onClick={() => setShowToken((v) => !v)}
                >
                  {showToken ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
                </Button>
              </div>
            </Field>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="lg" className="md:h-10">
              {savedNotice ? <Check aria-hidden /> : <Link2 aria-hidden />}
              {savedNotice ? "Saved" : "Save & Connect"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="md:h-10"
              loading={conn.kind === "testing"}
              disabled={!url.trim()}
              onClick={() => void runHealthCheck()}
            >
              {conn.kind !== "testing" && <Wifi aria-hidden />}
              Test Connection
            </Button>
            {LOCAL_MODE && url.trim() && token.trim() && (
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="md:h-10"
                loading={syncing}
                onClick={() => void handleManualSync()}
              >
                {!syncing && <RefreshCw aria-hidden />}
                Sync Drive
              </Button>
            )}
            {(url || token) && (
              <Button type="button" variant="ghost" size="lg" className="md:h-10" onClick={handleClear}>
                <Trash2 aria-hidden />
                Clear
              </Button>
            )}
          </div>
        </form>

        {formErr && (
          <Alert variant="danger">
            <AlertDescription>{formErr}</AlertDescription>
          </Alert>
        )}

        {conn.kind === "online" && (
          <Alert variant="success">
            <AlertTitle className="flex items-center gap-2">
              <Server className="size-4" aria-hidden />
              Colab Worker is online
            </AlertTitle>
            <AlertDescription className="flex flex-col gap-1.5 text-foreground">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                {conn.health.gpu && (
                  <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                    <Cpu className="size-3.5 text-primary" aria-hidden />
                    {conn.health.gpu}
                  </span>
                )}
                {conn.health.storage_root && (
                  <span className="inline-flex items-center gap-1.5 font-mono text-xs text-muted-foreground">
                    <HardDrive className="size-3.5" aria-hidden />
                    {conn.health.storage_root}
                  </span>
                )}
                {conn.health.authenticated === true && (
                  <span className="font-mono text-xs text-success">Bearer auth verified</span>
                )}
              </div>
              {syncNotice && <span className="text-xs text-muted-foreground">{syncNotice}</span>}
            </AlertDescription>
          </Alert>
        )}

        {conn.kind === "offline" && (
          <Alert variant="danger">
            <AlertTitle className="flex items-center gap-2">
              <WifiOff className="size-4" aria-hidden />
              Connection failed
            </AlertTitle>
            <AlertDescription>{conn.message}</AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Lists saved inputs/, labels/, outputs/, and models/ stored in Google Drive via GET {colabUrl}/files.
 */
export function ColabFilesBrowser() {
  const [data, setData] = useState<ColabFilesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [tab, setTab] = useState<ColabFileCategory>("outputs");

  const load = useCallback(async () => {
    const cfg = getColabConfig();
    if (!cfg.url || !cfg.token) {
      setData(null);
      setErr(null);
      return;
    }
    setLoading(true);
    setErr(null);
    try {
      const res = await listColabFiles();
      setData(res);
    } catch (e) {
      setErr(e instanceof ColabError ? e.message : (e as Error).message);
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => void load());
    const onChange = () => void load();
    window.addEventListener(COLAB_CHANGE_EVENT, onChange);
    window.addEventListener(DRIVE_SYNC_EVENT, onChange);
    return () => {
      window.removeEventListener(COLAB_CHANGE_EVENT, onChange);
      window.removeEventListener(DRIVE_SYNC_EVENT, onChange);
    };
  }, [load]);

  async function downloadFile(entry: ColabFileEntry) {
    const key = `${entry.category}/${entry.path}`;
    setDownloading(key);
    try {
      const blob = await fetchColabFileBlob(entry.category, entry.path);
      if (!blob) throw new Error("File no longer exists on Google Drive.");
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = entry.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
    } catch (e) {
      setErr(e instanceof ColabError ? e.message : (e as Error).message);
    } finally {
      setDownloading(null);
    }
  }

  const configured = Boolean(getColabConfig().url && getColabConfig().token);
  const labelEntries = data?.labels ?? [];
  const labelCount = data?.counts.labels ?? labelEntries.length;

  const renderList = (entries: ColabFileEntry[], emptyText: string) => {
    if (entries.length === 0) {
      return <p className="py-6 text-center text-sm text-muted-foreground">{emptyText}</p>;
    }
    return (
      <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
        {entries.slice(0, 100).map((f) => {
          const key = `${f.category}/${f.path}`;
          return (
            <li key={key} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
              <div className="flex min-w-0 flex-col">
                <span className="truncate font-mono text-xs font-medium">{f.path}</span>
                <span className="font-mono text-xs text-muted-foreground">
                  {fmtBytes(f.bytes)} · {new Date(f.updated_at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}
                </span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                loading={downloading === key}
                onClick={() => void downloadFile(f)}
              >
                {downloading !== key && <Download className="size-3.5" aria-hidden />}
                Download
              </Button>
            </li>
          );
        })}
        {entries.length > 100 && (
          <li className="px-4 py-2 text-center text-xs text-muted-foreground">
            Showing first 100 of {entries.length.toLocaleString("en-US")} files
          </li>
        )}
      </ul>
    );
  };

  return (
    <Card aria-labelledby="colab-files-h">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FolderOpen className="size-4 text-primary" aria-hidden />
          <h2 id="colab-files-h">Google Drive Storage</h2>
        </CardTitle>
        <CardAction>
          <Button variant="ghost" size="icon-sm" onClick={() => void load()} disabled={loading} aria-label="Refresh Drive files">
            <RefreshCw className={cn("size-4", loading && "animate-spin")} aria-hidden />
          </Button>
        </CardAction>
        <CardDescription>
          Live listing from <code className="font-mono text-xs">GET /files</code> in your mounted Drive folder{" "}
          <code className="font-mono text-xs">{data?.storage_root ?? "/content/drive/MyDrive/Colab/supabox"}</code>.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!configured && (
          <Alert>
            <AlertDescription>
              Save a Colab Worker URL and API Token above to browse uploaded images, YOLO labels, exported zips, and trained models stored on Google Drive.
            </AlertDescription>
          </Alert>
        )}

        {err && (
          <Alert variant="danger">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{err}</span>
              <Button variant="outline" size="sm" onClick={() => void load()}>
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {loading && !data && (
          <div className="flex flex-col gap-2" aria-busy aria-label="Loading Drive files">
            <Skeleton className="h-10 w-64" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}

        {data && (
          <>
            <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
              <span>
                Total stored: <strong className="font-mono text-foreground">{fmtBytes(data.total_bytes)}</strong>
              </span>
              <span>
                Inputs: <strong className="font-mono text-foreground">{data.counts.inputs}</strong>
              </span>
              <span>
                Labels: <strong className="font-mono text-foreground">{labelCount}</strong>
              </span>
              <span>
                Outputs: <strong className="font-mono text-foreground">{data.counts.outputs}</strong>
              </span>
              <span>
                Models: <strong className="font-mono text-foreground">{data.counts.models}</strong>
              </span>
            </div>

            <Tabs value={tab} onValueChange={(v) => setTab(v as ColabFileCategory)} className="gap-4">
              <TabsList>
                <TabsTrigger value="outputs">Outputs ({data.counts.outputs})</TabsTrigger>
                <TabsTrigger value="models">Models ({data.counts.models})</TabsTrigger>
                <TabsTrigger value="labels">Labels ({labelCount})</TabsTrigger>
                <TabsTrigger value="inputs">Inputs ({data.counts.inputs})</TabsTrigger>
              </TabsList>
              <TabsContent value="outputs">
                {renderList(data.outputs, "No exported YOLOv8 zips in outputs/ yet.")}
              </TabsContent>
              <TabsContent value="models">
                {renderList(data.models, "No trained models in models/ yet.")}
              </TabsContent>
              <TabsContent value="labels">
                {renderList(labelEntries, "No YOLO .txt label files synced to labels/ yet.")}
              </TabsContent>
              <TabsContent value="inputs">
                {renderList(data.inputs, "No uploaded images in inputs/ yet.")}
              </TabsContent>
            </Tabs>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Compact header trigger that lets any user configure their Colab Worker URL + API token
 * and download the Colab notebook without leaving the current page.
 */
export function ColabSettingsDialogButton() {
  const [configured, setConfigured] = useState(false);

  useEffect(() => {
    const sync = () => {
      const cfg = getColabConfig();
      setConfigured(Boolean(cfg.url && cfg.token));
    };
    sync();
    window.addEventListener(COLAB_CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(COLAB_CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="lg" className="md:h-10 md:px-3.5 md:text-sm">
          <span
            aria-hidden
            className={cn("size-2 rounded-full", configured ? "bg-success" : "bg-warning")}
          />
          <Cloud className="size-4" aria-hidden />
          <span className="hidden sm:inline">Colab Worker</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Colab Compute Settings</DialogTitle>
          <DialogDescription>
            Paste your active Cloudflare Tunnel URL and API token to sync datasets, images, labels, and GPU training with Google Drive.
          </DialogDescription>
        </DialogHeader>
        <ColabComputeSettings compact />
      </DialogContent>
    </Dialog>
  );
}
