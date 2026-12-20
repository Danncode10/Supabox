"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Cloud,
  CloudOff,
  FlaskConical,
  Images,
  Info,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  ScanSearch,
  Tags,
  Upload,
} from "lucide-react";
import { Annotator } from "@/components/annotator/annotator";
import { ACCEPT_ATTR, pickImages, prepareImageForUpload } from "@/components/admin/use-uploader";

const CLASS_PALETTE = [
  "#ff5a5f",
  "#22c55e",
  "#3b82f6",
  "#f59e0b",
  "#a855f7",
  "#06b6d4",
  "#ec4899",
  "#84cc16",
] as const;
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { thumbPathOf } from "@/lib/thumbs";
import { cn } from "@/lib/utils";
import {
  createShareAnnotatorAdapter,
  fetchSharedDataset,
  fetchSharedFileUrl,
  type SharedDatasetPayload,
} from "./share-adapter";
import { ShareModelTester } from "./share-model-tester";

interface ShareStatusState {
  checked: boolean;
  online: boolean;
  shareSupported: boolean;
  gpu: string | null;
  driveMounted: boolean;
  missingLink?: boolean;
  reason?: string;
}

interface GuestSession {
  token: string;
  username: string;
  role: "tester" | "labeler";
}

interface UploadEntry {
  name: string;
  state: "uploading" | "done" | "error";
  note?: string;
}

export function SharePortal({ datasetId, slug }: { datasetId: string; slug: string }) {
  const [status, setStatus] = useState<ShareStatusState>({
    checked: false,
    online: false,
    shareSupported: false,
    gpu: null,
    driveMounted: false,
  });
  const [checkingStatus, setCheckingStatus] = useState(false);

  // Guest session token is held strictly in React memory (never localStorage/sessionStorage).
  const [session, setSession] = useState<GuestSession | null>(null);
  const [datasetData, setDatasetData] = useState<SharedDatasetPayload | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [dataErr, setDataErr] = useState<string | null>(null);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const [loginErr, setLoginErr] = useState<string | null>(null);

  // Labeler UI state
  const [tab, setTab] = useState<"images" | "classes" | "test">("images");
  const [annotating, setAnnotating] = useState<{ open: boolean; imageId?: string }>({ open: false });
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const thumbsRef = useRef<Record<string, string>>({});

  // Upload state
  const pickerRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadLog, setUploadLog] = useState<UploadEntry[]>([]);

  // Add class state
  const [newClassName, setNewClassName] = useState("");
  const [newClassColor, setNewClassColor] = useState<string>(CLASS_PALETTE[0]);
  const [addingClass, setAddingClass] = useState(false);
  const [classErr, setClassErr] = useState<string | null>(null);
  const [classOk, setClassOk] = useState<string | null>(null);

  const checkStatus = useCallback(async () => {
    setCheckingStatus(true);
    try {
      const res = await fetch(
        `/api/share/status?w=${encodeURIComponent(slug)}&datasetId=${encodeURIComponent(datasetId)}`,
        { cache: "no-store" },
      );
      const json = (await res.json()) as Partial<ShareStatusState> & { error?: string };
      setStatus({
        checked: true,
        online: json.online === true,
        shareSupported: json.shareSupported === true,
        gpu: json.gpu ?? null,
        driveMounted: json.driveMounted === true,
        missingLink: json.missingLink,
        reason: json.reason || json.error,
      });
    } catch {
      setStatus({
        checked: true,
        online: false,
        shareSupported: false,
        gpu: null,
        driveMounted: false,
        reason: "Could not check the owner's Colab worker status.",
      });
    } finally {
      setCheckingStatus(false);
    }
  }, [slug, datasetId]);

  useEffect(() => {
    void checkStatus();
    const timer = setInterval(() => void checkStatus(), 30_000);
    return () => clearInterval(timer);
  }, [checkStatus]);

  const loadDataset = useCallback(
    async (activeSession: GuestSession) => {
      setLoadingData(true);
      setDataErr(null);
      try {
        const data = await fetchSharedDataset(slug, datasetId, activeSession.token);
        setDatasetData(data);
        setNewClassColor(CLASS_PALETTE[data.classes.length % CLASS_PALETTE.length]);
      } catch (e) {
        const msg = (e as Error).message;
        setDataErr(msg);
        if (/revoked|expired|sign in/i.test(msg)) {
          setSession(null);
          setDatasetData(null);
          setLoginErr(msg);
        }
      } finally {
        setLoadingData(false);
      }
    },
    [slug, datasetId],
  );

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginErr(null);
    setSigningIn(true);
    try {
      const res = await fetch("/api/share/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug,
          datasetId,
          username: username.trim(),
          password,
        }),
      });
      const json = (await res.json()) as {
        token?: string;
        user?: { username: string; role: "tester" | "labeler" };
        error?: string;
      };
      if (!res.ok || !json.token || !json.user) {
        throw new Error(json.error || "Sign in failed");
      }
      const nextSession: GuestSession = {
        token: json.token,
        username: json.user.username,
        role: json.user.role,
      };
      setSession(nextSession);
      setPassword("");
      await loadDataset(nextSession);
    } catch (e) {
      setLoginErr((e as Error).message);
    } finally {
      setSigningIn(false);
    }
  }

  function handleSignOut() {
    setAnnotating({ open: false });
    setSession(null);
    setDatasetData(null);
    setUploadLog([]);
    for (const u of Object.values(thumbsRef.current)) URL.revokeObjectURL(u);
    thumbsRef.current = {};
    setThumbs({});
  }

  // Load authenticated thumbnails for labeler image gallery
  useEffect(() => {
    if (!session || session.role !== "labeler" || !datasetData?.images?.length || annotating.open) return;
    let cancelled = false;
    const missing = datasetData.images.filter((img) => !thumbsRef.current[img.id]).slice(0, 40);
    if (missing.length === 0) return;

    void Promise.all(
      missing.map(async (img) => {
        try {
          const tUrl = await fetchSharedFileUrl(slug, datasetId, thumbPathOf(img.storage_path), session.token);
          if (cancelled) {
            URL.revokeObjectURL(tUrl);
            return;
          }
          thumbsRef.current[img.id] = tUrl;
          setThumbs((cur) => ({ ...cur, [img.id]: tUrl }));
        } catch {
          try {
            const fullUrl = await fetchSharedFileUrl(slug, datasetId, img.storage_path, session.token);
            if (cancelled) {
              URL.revokeObjectURL(fullUrl);
              return;
            }
            thumbsRef.current[img.id] = fullUrl;
            setThumbs((cur) => ({ ...cur, [img.id]: fullUrl }));
          } catch {
            /* skip unreadable */
          }
        }
      }),
    );

    return () => {
      cancelled = true;
    };
  }, [session, datasetData, slug, datasetId, annotating.open]);

  useEffect(() => {
    return () => {
      for (const u of Object.values(thumbsRef.current)) URL.revokeObjectURL(u);
    };
  }, []);

  const adapter = useMemo(() => {
    if (!session || session.role !== "labeler" || !annotating.open) return null;
    return createShareAnnotatorAdapter({
      slug,
      datasetId,
      token: session.token,
    });
  }, [session, slug, datasetId, annotating.open]);

  useEffect(() => {
    return () => adapter?.dispose();
  }, [adapter]);

  async function handleUploadFiles(list: FileList | null) {
    if (!session || session.role !== "labeler" || !list) return;
    const { ok } = pickImages(list);
    if (ok.length === 0) return;
    setUploading(true);
    setUploadLog(ok.map((f) => ({ name: f.name, state: "uploading" })));

    for (let i = 0; i < ok.length; i++) {
      const file = ok[i];
      try {
        const prepared = await prepareImageForUpload(file);
        const form = new FormData();
        form.set("file", prepared.blob, "image.jpg");
        if (prepared.thumb) form.set("thumb", prepared.thumb, "thumb.jpg");
        form.set("width", String(prepared.width));
        form.set("height", String(prepared.height));

        const res = await fetch(
          `/api/share/upload?w=${encodeURIComponent(slug)}&datasetId=${encodeURIComponent(datasetId)}`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${session.token}` },
            body: form,
          },
        );
        const json = (await res.json().catch(() => ({}))) as { image?: { name: string }; error?: string };
        if (!res.ok) throw new Error(json.error || `Upload failed (${res.status})`);
        setUploadLog((cur) =>
          cur.map((it, idx) => (idx === i ? { ...it, state: "done", note: json.image?.name ? `Saved as ${json.image.name}` : "Uploaded" } : it)),
        );
      } catch (e) {
        setUploadLog((cur) =>
          cur.map((it, idx) => (idx === i ? { ...it, state: "error", note: (e as Error).message } : it)),
        );
      }
    }

    setUploading(false);
    await loadDataset(session);
  }

  async function handleAddClass(e: React.FormEvent) {
    e.preventDefault();
    if (!session || session.role !== "labeler") return;
    const trimmed = newClassName.trim();
    if (!trimmed) return;
    setAddingClass(true);
    setClassErr(null);
    setClassOk(null);
    try {
      const res = await fetch("/api/share/classes", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({
          slug,
          datasetId,
          name: trimmed,
          color: newClassColor,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(json.error || "Could not add class");
      setNewClassName("");
      setClassOk(`Added class "${trimmed}" to Google Drive.`);
      await loadDataset(session);
    } catch (e) {
      setClassErr((e as Error).message);
    } finally {
      setAddingClass(false);
    }
  }

  // Full-viewport Labeler annotator overlay
  if (session?.role === "labeler" && annotating.open && adapter) {
    return (
      <div className="flex min-h-dvh flex-col bg-background">
        <div className="flex items-center justify-between border-b border-border bg-card px-4 py-2 text-xs">
          <div className="flex items-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setAnnotating({ open: false });
                void loadDataset(session);
              }}
            >
              <ArrowLeft className="size-3.5" aria-hidden />
              Back to shared workspace
            </Button>
            <span className="hidden text-muted-foreground sm:inline">
              Signed in as <strong className="font-mono text-foreground">{session.username}</strong> (Labeler) · Auto-saving to owner&apos;s Drive
            </span>
          </div>
          <Badge variant={status.online ? "success" : "warning"} dot>
            {status.online ? "Colab online" : "Colab offline"}
          </Badge>
        </div>
        <div className="flex-1">
          <Annotator datasetId={datasetId} adapter={adapter} initialImageId={annotating.imageId} />
        </div>
      </div>
    );
  }

  const images = datasetData?.images ?? [];
  const totalImages = images.length;
  const doneImages = images.filter((i) => i.status === "done").length;
  const pct = totalImages ? Math.round((doneImages / totalImages) * 100) : 0;

  return (
    <div className="min-h-dvh bg-background text-foreground">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
              <ScanSearch className="size-4" aria-hidden />
            </div>
            <div>
              <p className="text-sm font-semibold leading-tight">Supabox Shared</p>
              <p className="text-xs text-muted-foreground">
                {datasetData?.dataset.name ?? "Dataset collaborator portal"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant={status.online && status.shareSupported ? "success" : status.online ? "warning" : "neutral"}
              dot
            >
              {!status.checked
                ? "Checking Colab…"
                : status.online && status.shareSupported
                  ? `Colab online${status.gpu ? ` · ${status.gpu}` : ""}`
                  : status.online
                    ? "Owner notebook outdated"
                    : "Owner's Colab is offline"}
            </Badge>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8"
              title="Refresh Colab status"
              disabled={checkingStatus}
              onClick={() => void checkStatus()}
            >
              <RefreshCw className={cn("size-3.5", checkingStatus && "animate-spin")} aria-hidden />
            </Button>

            {session && (
              <>
                <Badge variant={session.role === "labeler" ? "info" : "neutral"}>
                  {session.username} · {session.role === "labeler" ? "Labeler" : "Tester"}
                </Badge>
                <Button type="button" variant="outline" size="sm" onClick={handleSignOut}>
                  <LogOut className="size-3.5" aria-hidden />
                  Sign out
                </Button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-6 sm:px-6">
        {/* Colab online/offline & Google Drive info banner */}
        {status.checked && !status.online && (
          <Alert variant="warning">
            <CloudOff className="size-4" aria-hidden />
            <AlertTitle>The dataset owner&apos;s Google Colab is currently offline</AlertTitle>
            <AlertDescription>
              {status.reason || "This dataset runs through the owner's Google Colab session."}{" "}
              Make sure you have permission from the dataset owner (and Google Drive access if required) and ask them to turn on their Colab notebook or share the latest link.
            </AlertDescription>
          </Alert>
        )}

        {status.checked && status.online && !status.shareSupported && (
          <Alert variant="warning">
            <AlertTriangle className="size-4" aria-hidden />
            <AlertTitle>Owner&apos;s Colab notebook needs a one-time update</AlertTitle>
            <AlertDescription>
              The owner&apos;s Colab worker is online, but it is running an older notebook without collaborator login. Ask them to download the latest <code>colab_worker.ipynb</code> from Supabox and re-run it.
            </AlertDescription>
          </Alert>
        )}

        {/* Unauthenticated Sign-In View */}
        {!session ? (
          <div className="mx-auto flex w-full max-w-md flex-col gap-4 pt-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Lock className="size-4 text-primary" aria-hidden />
                  <span>Sign in to shared dataset</span>
                </CardTitle>
                <CardDescription>
                  Enter the username and password the dataset owner created for you. Your access is scoped strictly to this dataset.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={(e) => void handleLogin(e)} className="flex flex-col gap-4">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="guest-user">Username</Label>
                    <Input
                      id="guest-user"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Your assigned username"
                      autoComplete="username"
                      required
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="guest-pass">Password</Label>
                    <Input
                      id="guest-pass"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Your assigned password"
                      autoComplete="current-password"
                      required
                    />
                  </div>
                  {loginErr && (
                    <Alert variant="danger">
                      <AlertDescription>{loginErr}</AlertDescription>
                    </Alert>
                  )}
                  <Button
                    type="submit"
                    size="lg"
                    disabled={signingIn || !username.trim() || !password || !status.online || !status.shareSupported}
                  >
                    {signingIn ? "Signing in…" : "Sign in"}
                  </Button>
                </form>
              </CardContent>
            </Card>

            <div className="flex items-start gap-2.5 rounded-xl border border-border bg-card/50 p-3.5 text-xs leading-relaxed text-muted-foreground">
              <Info className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
              <div className="flex flex-col gap-1">
                <p className="font-medium text-foreground">Google Drive &amp; Colab permission</p>
                <p>
                  Make sure you have permission from the dataset owner in their shared Google Drive and that the status badge above shows <strong>Colab online</strong>. Uploaded images, classes, labels, and models sync through the owner&apos;s Google Drive via Colab.
                </p>
              </div>
            </div>
          </div>
        ) : (
          /* Authenticated Guest Workspace */
          <div className="flex flex-col gap-6">
            {dataErr && (
              <Alert variant="danger">
                <AlertDescription>{dataErr}</AlertDescription>
              </Alert>
            )}

            {loadingData && !datasetData ? (
              <p className="text-sm text-muted-foreground">Loading shared dataset…</p>
            ) : datasetData ? (
              <>
                {/* Dataset header */}
                <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                  <div className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{datasetData.dataset.name}</h1>
                      <Badge variant={session.role === "labeler" ? "info" : "neutral"}>
                        {session.role === "labeler" ? "Labeler access" : "Model Tester access"}
                      </Badge>
                    </div>
                    {session.role === "labeler" ? (
                      <div className="flex items-center gap-4">
                        <Progress
                          value={pct}
                          tone={totalImages > 0 && pct === 100 ? "success" : "primary"}
                          aria-label="Labeled"
                          className="w-40 sm:w-56"
                        />
                        <span className="text-sm text-muted-foreground">
                          <span className="font-mono tabular-nums text-foreground">{doneImages}</span> of{" "}
                          <span className="font-mono tabular-nums text-foreground">{totalImages}</span> labeled
                        </span>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span>Classes:</span>
                        {datasetData.classes.length === 0 ? (
                          <span>None yet</span>
                        ) : (
                          datasetData.classes.map((c) => (
                            <span
                              key={c.id}
                              className="inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-foreground"
                            >
                              <span className="size-2 rounded-full" style={{ background: c.color }} aria-hidden />
                              {c.name}
                            </span>
                          ))
                        )}
                      </div>
                    )}
                  </div>

                  {session.role === "labeler" && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => void loadDataset(session)}
                        disabled={loadingData}
                      >
                        <RefreshCw className={cn("size-4", loadingData && "animate-spin")} aria-hidden />
                        Refresh
                      </Button>
                      <Button
                        type="button"
                        disabled={totalImages === 0 || !status.online}
                        onClick={() => setAnnotating({ open: true })}
                      >
                        <ScanSearch className="size-4" aria-hidden />
                        Open labeler
                      </Button>
                    </div>
                  )}
                </div>

                {/* Live Drive/Colab note for labelers */}
                {session.role === "labeler" && (
                  <div className="flex items-center gap-2.5 rounded-xl border border-border bg-card/50 px-3.5 py-2.5 text-xs text-muted-foreground">
                    <Cloud className="size-4 shrink-0 text-primary" aria-hidden />
                    <span>
                      Connected to the owner&apos;s Google Drive via Colab. Make sure you have permission in the shared Google Drive — uploaded images, new classes, and bounding boxes save directly to this dataset while Colab is online.
                    </span>
                  </div>
                )}

                {/* Tester Role -> Model Testing Only */}
                {session.role === "tester" ? (
                  <ShareModelTester
                    slug={slug}
                    datasetId={datasetId}
                    token={session.token}
                    classes={datasetData.classes.map((c) => ({ name: c.name, color: c.color }))}
                    model={datasetData.model}
                    onReloadRequest={() => void loadDataset(session)}
                  />
                ) : (
                  /* Labeler Role -> Images & Upload, Classes, Test Model */
                  <Tabs value={tab} onValueChange={(v) => setTab(v as "images" | "classes" | "test")} className="gap-6">
                    <TabsList>
                      <TabsTrigger value="images">
                        <Images aria-hidden />
                        Images ({totalImages})
                      </TabsTrigger>
                      <TabsTrigger value="classes">
                        <Tags aria-hidden />
                        Classes ({datasetData.classes.length})
                      </TabsTrigger>
                      <TabsTrigger value="test">
                        <FlaskConical aria-hidden />
                        Test model
                      </TabsTrigger>
                    </TabsList>

                    {/* Images & Upload */}
                    <TabsContent value="images" className="flex flex-col gap-4">
                      <Card>
                        <CardHeader className="pb-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <CardTitle className="text-base">Upload images</CardTitle>
                              <CardDescription>
                                Images are compressed in your browser and saved directly into the owner&apos;s Google Drive (up to 30/min).
                              </CardDescription>
                            </div>
                            <Button
                              type="button"
                              disabled={uploading || !status.online}
                              onClick={() => pickerRef.current?.click()}
                            >
                              <Upload className="size-4" aria-hidden />
                              {uploading ? "Uploading…" : "Upload images"}
                            </Button>
                          </div>
                        </CardHeader>
                        <input
                          ref={pickerRef}
                          type="file"
                          multiple
                          accept={ACCEPT_ATTR}
                          className="sr-only"
                          onChange={(e) => {
                            void handleUploadFiles(e.target.files);
                            e.target.value = "";
                          }}
                        />
                        {uploadLog.length > 0 && (
                          <CardContent className="flex flex-col gap-1.5 pt-0 text-xs">
                            {uploadLog.map((u, idx) => (
                              <div key={idx} className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5">
                                <span className="truncate font-mono">{u.name}</span>
                                <span
                                  className={cn(
                                    "shrink-0",
                                    u.state === "done"
                                      ? "text-emerald-400"
                                      : u.state === "error"
                                        ? "text-destructive"
                                        : "text-muted-foreground",
                                  )}
                                >
                                  {u.note || (u.state === "uploading" ? "Uploading…" : u.state)}
                                </span>
                              </div>
                            ))}
                          </CardContent>
                        )}
                      </Card>

                      {images.length === 0 ? (
                        <p className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                          No images in this dataset yet. Upload images above to get started.
                        </p>
                      ) : (
                        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                          {images.map((img) => {
                            const thumb = thumbs[img.id];
                            return (
                              <button
                                key={img.id}
                                type="button"
                                onClick={() => setAnnotating({ open: true, imageId: img.id })}
                                className="group flex flex-col overflow-hidden rounded-xl border border-border bg-card text-left transition-colors hover:border-primary"
                              >
                                <div className="relative aspect-[4/3] w-full bg-muted">
                                  {thumb ? (
                                    // eslint-disable-next-line @next/next/no-img-element -- authenticated blob URL
                                    <img
                                      src={thumb}
                                      alt={img.name}
                                      className="size-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                                    />
                                  ) : (
                                    <div className="grid size-full place-items-center text-xs text-muted-foreground">
                                      Loading…
                                    </div>
                                  )}
                                  <span
                                    className={cn(
                                      "absolute right-2 top-2 rounded-full px-2 py-0.5 text-[10px] font-medium",
                                      img.status === "done"
                                        ? "bg-emerald-500/90 text-black"
                                        : img.status === "in_progress"
                                          ? "bg-sky-500/90 text-black"
                                          : img.status === "skipped"
                                            ? "bg-amber-500/90 text-black"
                                            : "bg-black/70 text-white",
                                    )}
                                  >
                                    {img.status.replace("_", " ")}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between px-2.5 py-1.5">
                                  <span className="truncate font-mono text-xs">{img.name}</span>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </TabsContent>

                    {/* Classes */}
                    <TabsContent value="classes" className="flex max-w-2xl flex-col gap-4">
                      <Card>
                        <CardHeader>
                          <CardTitle className="text-base">Add a class</CardTitle>
                          <CardDescription>
                            New classes are appended to this dataset and written to <code>classes.txt</code> in the owner&apos;s Google Drive.
                          </CardDescription>
                        </CardHeader>
                        <CardContent>
                          <form onSubmit={(e) => void handleAddClass(e)} className="flex flex-col gap-4">
                            <div className="flex flex-col gap-2 sm:flex-row">
                              <Input
                                value={newClassName}
                                onChange={(e) => setNewClassName(e.target.value)}
                                placeholder="e.g. ripe_tomato"
                                maxLength={64}
                                required
                              />
                              <Button type="submit" disabled={addingClass || !newClassName.trim() || !status.online}>
                                <Plus className="size-4" aria-hidden />
                                {addingClass ? "Adding…" : "Add class"}
                              </Button>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs text-muted-foreground">Color:</span>
                              {CLASS_PALETTE.map((c) => (
                                <button
                                  key={c}
                                  type="button"
                                  aria-label={`Color ${c}`}
                                  onClick={() => setNewClassColor(c)}
                                  className={cn(
                                    "size-6 rounded-full border-2 transition-transform",
                                    newClassColor === c ? "scale-110 border-foreground" : "border-transparent",
                                  )}
                                  style={{ background: c }}
                                />
                              ))}
                            </div>
                            {classErr && (
                              <Alert variant="danger">
                                <AlertDescription>{classErr}</AlertDescription>
                              </Alert>
                            )}
                            {classOk && (
                              <p className="flex items-center gap-1.5 text-xs text-emerald-400">
                                <CheckCircle2 className="size-3.5" aria-hidden />
                                {classOk}
                              </p>
                            )}
                          </form>
                        </CardContent>
                      </Card>

                      <Card>
                        <CardHeader>
                          <CardTitle className="text-base">Current classes ({datasetData.classes.length})</CardTitle>
                        </CardHeader>
                        <CardContent>
                          {datasetData.classes.length === 0 ? (
                            <p className="text-sm text-muted-foreground">No classes yet. Add one above before labeling.</p>
                          ) : (
                            <div className="divide-y divide-border rounded-xl border border-border">
                              {datasetData.classes.map((c) => (
                                <div key={c.id} className="flex items-center justify-between px-3.5 py-2.5 text-sm">
                                  <span className="flex items-center gap-2.5 font-medium">
                                    <span className="size-3 rounded-full" style={{ background: c.color }} aria-hidden />
                                    {c.name}
                                  </span>
                                  <span className="font-mono text-xs text-muted-foreground">id {c.idx}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </CardContent>
                      </Card>
                    </TabsContent>

                    {/* Test Model */}
                    <TabsContent value="test">
                      <ShareModelTester
                        slug={slug}
                        datasetId={datasetId}
                        token={session.token}
                        classes={datasetData.classes.map((c) => ({ name: c.name, color: c.color }))}
                        model={datasetData.model}
                        onReloadRequest={() => void loadDataset(session)}
                      />
                    </TabsContent>
                  </Tabs>
                )}
              </>
            ) : null}
          </div>
        )}
      </main>
    </div>
  );
}
