"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FlaskConical,
  KeyRound,
  Pause,
  Play,
  RefreshCw,
  ScanSearch,
  Share2,
  ShieldCheck,
  Trash2,
  UserPlus,
  Wand2,
} from "lucide-react";
import { checkColabHealth } from "@/lib/colab/client";
import { COLAB_CHANGE_EVENT, getColabConfig } from "@/lib/colab/config";
import { pushDbToDrive } from "@/lib/colab/sync";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

type ShareRole = "tester" | "labeler";

interface ShareAccount {
  id: string;
  datasetId: string;
  username: string;
  role: ShareRole;
  active: boolean;
  createdAt: string;
}

interface WorkerShareHealth {
  checked: boolean;
  online: boolean;
  shareSupported: boolean;
  gpu?: string;
}

function extractSlugFromUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    const suffix = ".trycloudflare.com";
    if (!host.endsWith(suffix)) return null;
    const slug = host.slice(0, -suffix.length);
    return /^[a-z0-9](?:[a-z0-9-]{1,78}[a-z0-9])?$/i.test(slug) ? slug : null;
  } catch {
    return null;
  }
}

function generatePassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

export function SharePanel({
  datasetId,
  datasetName,
  onCountChange,
}: {
  datasetId: string;
  datasetName: string;
  onCountChange?: (count: number) => void;
}) {
  const [shares, setShares] = useState<ShareAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [syncNote, setSyncNote] = useState<string | null>(null);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [role, setRole] = useState<ShareRole>("tester");
  const [creating, setCreating] = useState(false);

  const [justCreated, setJustCreated] = useState<{ username: string; password: string; role: ShareRole } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [resetId, setResetId] = useState<string | null>(null);
  const [resetPass, setResetPass] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const [colabUrl, setColabUrl] = useState("");
  const origin = useSyncExternalStore(
    () => () => {},
    () => window.location.origin,
    () => "",
  );
  const [health, setHealth] = useState<WorkerShareHealth>({ checked: false, online: false, shareSupported: false });

  const refreshColab = useCallback(async () => {
    const cfg = getColabConfig();
    setColabUrl(cfg.url);
    if (!cfg.url) {
      setHealth({ checked: true, online: false, shareSupported: false });
      return;
    }
    try {
      const res = await checkColabHealth(cfg, 8_000);
      const raw = res as unknown as { share_api?: boolean; gpu?: string };
      setHealth({
        checked: true,
        online: res.status === "ok",
        shareSupported: raw.share_api === true,
        gpu: raw.gpu,
      });
    } catch {
      setHealth({ checked: true, online: false, shareSupported: false });
    }
  }, []);

  const loadShares = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await fetch(`/api/datasets/${datasetId}/shares`, { cache: "no-store" });
      const json = (await res.json()) as { data?: ShareAccount[]; error?: string };
      if (!res.ok) throw new Error(json.error || "Could not load shared users");
      const list = json.data ?? [];
      setShares(list);
      onCountChange?.(list.filter((s) => s.active).length);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [datasetId, onCountChange]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch
    void loadShares();
    void refreshColab();
    const onColab = () => void refreshColab();
    window.addEventListener(COLAB_CHANGE_EVENT, onColab);
    return () => window.removeEventListener(COLAB_CHANGE_EVENT, onColab);
  }, [loadShares, refreshColab]);

  const slug = useMemo(() => extractSlugFromUrl(colabUrl), [colabUrl]);
  const shareLink = useMemo(() => {
    if (!origin) return "";
    return slug ? `${origin}/share/${datasetId}?w=${encodeURIComponent(slug)}` : `${origin}/share/${datasetId}`;
  }, [origin, datasetId, slug]);

  async function syncToDriveNow() {
    setSyncNote(null);
    try {
      const res = await pushDbToDrive();
      if (res) {
        setSyncNote("Synced access changes to Google Drive.");
      }
    } catch {
      setSyncNote("Saved locally. Start Google Colab and sync Drive so remote guests can sign in.");
    }
  }

  function copyText(text: string, key: string) {
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 2000);
    });
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setCreating(true);
    try {
      const res = await fetch(`/api/datasets/${datasetId}/shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: username.trim(), password, role }),
      });
      const json = (await res.json()) as { data?: ShareAccount; error?: string };
      if (!res.ok || !json.data) throw new Error(json.error || "Could not add user");

      setJustCreated({ username: json.data.username, password, role: json.data.role });
      setUsername("");
      setPassword("");
      await loadShares();
      await syncToDriveNow();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setCreating(false);
    }
  }

  async function handlePatch(shareId: string, patch: { active?: boolean; role?: ShareRole; password?: string }) {
    setErr(null);
    setBusyId(shareId);
    try {
      const res = await fetch(`/api/datasets/${datasetId}/shares`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shareId, ...patch }),
      });
      const json = (await res.json()) as { data?: ShareAccount; error?: string };
      if (!res.ok) throw new Error(json.error || "Could not update user");
      if (patch.password) {
        setResetId(null);
        setResetPass("");
      }
      await loadShares();
      await syncToDriveNow();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(shareId: string) {
    setErr(null);
    setBusyId(shareId);
    try {
      const res = await fetch(`/api/datasets/${datasetId}/shares`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shareId }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(json.error || "Could not remove user");
      await loadShares();
      await syncToDriveNow();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  const inviteSnippet = justCreated
    ? [
        `Supabox access for "${datasetName}" (${justCreated.role === "labeler" ? "Labeler" : "Model Tester"}):`,
        `Link: ${shareLink}`,
        `Username: ${justCreated.username}`,
        `Password: ${justCreated.password}`,
        `Note: Make sure you have permission in my shared Google Drive and open the link while my Google Colab session is running.`,
      ].join("\n")
    : "";

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      {/* 1. Shareable link card */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2">
              <Share2 className="size-4 text-primary" aria-hidden />
              <span>Share {datasetName}</span>
            </CardTitle>
            {health.checked && (
              <Badge variant={health.online && health.shareSupported ? "success" : health.online ? "warning" : "neutral"} dot>
                {health.online && health.shareSupported
                  ? `Colab online${health.gpu ? ` · ${health.gpu}` : ""}`
                  : health.online
                    ? "Notebook update needed"
                    : "Colab offline"}
              </Badge>
            )}
          </div>
          <CardDescription>
            Send this link with a username and password below. Access is locked strictly to <strong>{datasetName}</strong> — other datasets stay private and your master Colab token is never shared.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {!slug && (
            <Alert variant="warning">
              <AlertTitle>Connect Google Colab first</AlertTitle>
              <AlertDescription>
                Open <strong>Colab Compute</strong> and save your active Cloudflare Tunnel URL so the share link can connect guests to this dataset.
              </AlertDescription>
            </Alert>
          )}

          {health.checked && health.online && !health.shareSupported && (
            <Alert variant="warning">
              <AlertTitle>Update your Colab notebook once to enable guest sign-in</AlertTitle>
              <AlertDescription className="flex flex-col gap-2">
                <span>
                  Your currently running Colab worker predates the Share API. Download the updated <code>colab_worker.ipynb</code> and run it in Google Colab so invited Testers and Labelers can log in.
                </span>
                <div>
                  <Button asChild size="sm" variant="outline">
                    <a href="/api/colab-notebook" download="colab_worker.ipynb">
                      <Download className="size-3.5" aria-hidden />
                      Download updated colab_worker.ipynb
                    </a>
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          )}

          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              readOnly
              value={shareLink}
              aria-label="Shareable link"
              className="font-mono text-xs"
              onFocus={(e) => e.currentTarget.select()}
            />
            <div className="flex shrink-0 gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={!shareLink}
                onClick={() => copyText(shareLink, "link")}
              >
                {copiedKey === "link" ? <Check className="size-4 text-primary" aria-hidden /> : <Copy className="size-4" aria-hidden />}
                {copiedKey === "link" ? "Copied" : "Copy link"}
              </Button>
              <Button asChild type="button" variant="ghost" disabled={!slug}>
                <a href={shareLink} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="size-4" aria-hidden />
                  Open
                </a>
              </Button>
            </div>
          </div>

          <div className="rounded-lg border border-border bg-muted/30 p-3 text-xs leading-relaxed text-muted-foreground">
            <p className="font-medium text-foreground">How sharing works with Google Drive &amp; Colab</p>
            <p className="mt-1">
              Every action passes securely through your running Colab worker into your Google Drive. Make sure invited collaborators have permission in your shared Google Drive if needed, and keep Colab running while they test or label. If you restart Colab later, copy the refreshed link here (all accounts stay saved in Drive).
            </p>
          </div>
        </CardContent>
      </Card>

      {/* 2. Add collaborator form */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <UserPlus className="size-4 text-primary" aria-hidden />
            <span>Add a user for this dataset</span>
          </CardTitle>
          <CardDescription>
            Create a username and password scoped only to <strong>{datasetName}</strong>. Passwords are stored as salted cryptographic hashes.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={(e) => void handleCreate(e)} className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="share-username">Username</Label>
                <Input
                  id="share-username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="e.g. alex_tester"
                  autoComplete="off"
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="share-password">Password</Label>
                <div className="flex gap-1.5">
                  <div className="relative flex-1">
                    <Input
                      id="share-password"
                      type={showPass ? "text" : "password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="At least 6 characters"
                      autoComplete="new-password"
                      className="pr-9"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPass((v) => !v)}
                      aria-label={showPass ? "Hide password" : "Show password"}
                      className="absolute inset-y-0 right-0 flex items-center px-2.5 text-muted-foreground hover:text-foreground"
                    >
                      {showPass ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                    </button>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    title="Generate strong password"
                    onClick={() => {
                      setPassword(generatePassword());
                      setShowPass(true);
                    }}
                  >
                    <Wand2 className="size-4" />
                  </Button>
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <Label>Role</Label>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setRole("tester")}
                  className={cn(
                    "flex flex-col gap-1 rounded-xl border p-3.5 text-left transition-colors",
                    role === "tester"
                      ? "border-primary bg-primary/10"
                      : "border-border bg-card hover:bg-accent/50",
                  )}
                >
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    <FlaskConical className="size-4 text-primary" aria-hidden />
                    Model Tester
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Can test the trained ONNX model on photos &amp; live camera. Cannot see or edit dataset images, labels, or classes.
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setRole("labeler")}
                  className={cn(
                    "flex flex-col gap-1 rounded-xl border p-3.5 text-left transition-colors",
                    role === "labeler"
                      ? "border-primary bg-primary/10"
                      : "border-border bg-card hover:bg-accent/50",
                  )}
                >
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    <ScanSearch className="size-4 text-primary" aria-hidden />
                    Labeler
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Can label images, upload new photos, add classes, and test the model for this dataset only.
                  </span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={creating || !username.trim() || password.length < 6}>
                <UserPlus className="size-4" aria-hidden />
                {creating ? "Adding user…" : "Add user"}
              </Button>
              {syncNote && <span className="text-xs text-muted-foreground">{syncNote}</span>}
            </div>
          </form>

          {justCreated && (
            <Alert variant="success" className="mt-4">
              <AlertTitle>User &ldquo;{justCreated.username}&rdquo; created</AlertTitle>
              <AlertDescription className="flex flex-col gap-2">
                <p className="text-xs">
                  Copy and send these details now — passwords cannot be viewed again later (you can reset them anytime).
                </p>
                <pre className="overflow-x-auto rounded-md border border-border bg-background/70 p-2.5 font-mono text-xs text-foreground">
                  {inviteSnippet}
                </pre>
                <div className="flex gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => copyText(inviteSnippet, "invite")}>
                    {copiedKey === "invite" ? <Check className="size-3.5 text-primary" /> : <Copy className="size-3.5" />}
                    {copiedKey === "invite" ? "Copied invite" : "Copy invite message"}
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setJustCreated(null)}>
                    Dismiss
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          )}

          {err && (
            <Alert variant="danger" className="mt-4">
              <AlertDescription>{err}</AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>

      {/* 3. Shared users list */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">People with access ({shares.length})</CardTitle>
              <CardDescription>Pause or remove anyone at any time to revoke their session immediately.</CardDescription>
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={() => void Promise.all([loadShares(), refreshColab()])}>
              <RefreshCw className="size-3.5" aria-hidden />
              Refresh
            </Button>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading shared users…</p>
          ) : shares.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
              No shared users for <strong>{datasetName}</strong> yet. Add a Tester or Labeler above.
            </p>
          ) : (
            <div className="divide-y divide-border rounded-xl border border-border">
              {shares.map((u) => {
                const busy = busyId === u.id;
                return (
                  <div key={u.id} className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate font-mono text-sm font-medium">{u.username}</span>
                        <Badge variant={u.role === "labeler" ? "info" : "neutral"}>
                          {u.role === "labeler" ? "Labeler" : "Tester"}
                        </Badge>
                        <Badge variant={u.active ? "success" : "warning"} dot>
                          {u.active ? "Active" : "Paused"}
                        </Badge>
                      </div>
                      <span className="text-xs text-muted-foreground">
                        Added {u.createdAt ? u.createdAt.slice(0, 10) : "recently"}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void handlePatch(u.id, { role: u.role === "labeler" ? "tester" : "labeler" })}
                      >
                        Switch to {u.role === "labeler" ? "Tester" : "Labeler"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void handlePatch(u.id, { active: !u.active })}
                      >
                        {u.active ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
                        {u.active ? "Pause" : "Resume"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => {
                          setResetId((cur) => (cur === u.id ? null : u.id));
                          setResetPass("");
                        }}
                        title="Reset password"
                      >
                        <KeyRound className="size-3.5" aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void handleDelete(u.id)}
                        className="text-destructive hover:text-destructive"
                        title="Remove user"
                      >
                        <Trash2 className="size-3.5" aria-hidden />
                      </Button>
                    </div>

                    {resetId === u.id && (
                      <div className="flex w-full items-center gap-2 pt-1 sm:col-span-2">
                        <Input
                          type="text"
                          value={resetPass}
                          onChange={(e) => setResetPass(e.target.value)}
                          placeholder="New password (6+ chars)"
                          className="h-8 text-xs"
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setResetPass(generatePassword())}
                        >
                          Generate
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={busy || resetPass.length < 6}
                          onClick={() => void handlePatch(u.id, { password: resetPass })}
                        >
                          Save
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex items-start gap-2 rounded-lg border border-border/70 bg-muted/20 p-3 text-xs text-muted-foreground">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
            <span>
              <strong>Anti-spam &amp; security active:</strong> 5-attempt sign-in lockout, guest upload caps (30/min, 200/hr, 12 MB max), class creation cap (15/10 min), and instant session revocation when paused or removed.
            </span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
