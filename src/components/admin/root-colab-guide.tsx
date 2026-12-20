"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Cloud,
  ExternalLink,
  FileCode2,
  Power,
  ShieldCheck,
} from "lucide-react";
import { COLAB_CHANGE_EVENT, getColabConfig } from "@/lib/colab/config";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ColabComputeSettings } from "./colab-settings";

/**
 * Root-page onboarding guide & Colab safety reminder:
 * - When disconnected: shows a 3-step guide (Download notebook -> Open Google Colab -> Paste credentials)
 *   plus privacy isolation details and a warning to turn off Colab when finished.
 * - When connected: collapses into a single compact status bar with a toggle to view the guide
 *   and a constant reminder to disconnect the Colab runtime when done.
 */
export function RootColabGuide() {
  const [configured, setConfigured] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [showConnectForm, setShowConnectForm] = useState(false);

  useEffect(() => {
    const sync = () => {
      const cfg = getColabConfig();
      const hasCfg = Boolean(cfg.url && cfg.token);
      setConfigured(hasCfg);
    };
    sync();
    window.addEventListener(COLAB_CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(COLAB_CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  if (configured && !expanded) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm [box-shadow:var(--inset-highlight),var(--elev-xs)]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <span className="inline-flex items-center gap-2 font-medium text-foreground">
            <span className="size-2 rounded-full bg-success" aria-hidden />
            Colab Worker connected
          </span>
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Power className="size-3.5 text-warning" aria-hidden />
            Remember to click <strong className="font-medium text-foreground">Runtime → Disconnect and delete runtime</strong> in Colab when finished.
          </span>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setExpanded(true)}>
          Setup guide
          <ChevronDown className="size-4" aria-hidden />
        </Button>
      </div>
    );
  }

  return (
    <Card aria-labelledby="root-guide-h" className="border-border">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Cloud className="size-4 text-primary" aria-hidden />
          <h2 id="root-guide-h">Start with your own Google Colab &amp; Google Drive</h2>
        </CardTitle>
        <CardAction className="flex items-center gap-2">
          <Badge variant={configured ? "success" : "warning"} dot>
            {configured ? "Connected" : "Setup required"}
          </Badge>
          {configured && (
            <Button variant="ghost" size="sm" onClick={() => setExpanded(false)}>
              Hide
              <ChevronUp className="size-4" aria-hidden />
            </Button>
          )}
        </CardAction>
        <CardDescription>
          Supabox uses a Bring-Your-Own-Colab model: every user connects their own Google Colab notebook and Google Drive—no shared credentials or third-party image storage.
        </CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        <div className="grid gap-3 md:grid-cols-3">
          <div className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-background/60 p-3.5">
            <div className="flex flex-col gap-1">
              <span className="font-mono text-xs text-primary">STEP 1</span>
              <h3 className="text-sm font-semibold">Launch Colab Worker</h3>
              <p className="text-xs text-muted-foreground">
                Download <code className="font-mono text-foreground">colab_worker.ipynb</code> and upload it to Google Colab (or reopen your saved copy in Drive).
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" asChild>
                <a href="/api/colab-notebook" download="colab_worker.ipynb">
                  <FileCode2 className="size-3.5" aria-hidden />
                  Download notebook
                </a>
              </Button>
              <Button variant="default" size="sm" asChild>
                <a href="https://colab.research.google.com/" target="_blank" rel="noopener noreferrer">
                  Open Google Colab
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-1 rounded-lg border border-border bg-background/60 p-3.5">
            <span className="font-mono text-xs text-primary">STEP 2</span>
            <h3 className="text-sm font-semibold">Select T4 GPU &amp; Run All</h3>
            <p className="text-xs text-muted-foreground">
              In Colab, choose <strong className="font-medium text-foreground">Runtime → Change runtime type → T4 GPU</strong>, then click{" "}
              <strong className="font-medium text-foreground">Runtime → Run all</strong> and allow Google Drive access.
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Wait for Cell 4 to print your <strong className="font-medium text-foreground">Colab Worker URL</strong> and{" "}
              <strong className="font-medium text-foreground">API Token</strong>.
            </p>
          </div>

          <div className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-background/60 p-3.5">
            <div className="flex flex-col gap-1">
              <span className="font-mono text-xs text-primary">STEP 3</span>
              <h3 className="text-sm font-semibold">Paste Credentials</h3>
              <p className="text-xs text-muted-foreground">
                Paste your URL &amp; API Token here. Existing datasets, images, YOLO labels, and models in your Drive load automatically.
              </p>
            </div>
            <Button
              type="button"
              variant={showConnectForm ? "outline" : "default"}
              size="sm"
              onClick={() => setShowConnectForm((v) => !v)}
            >
              {showConnectForm ? "Hide connection form" : "Paste Colab credentials"}
            </Button>
          </div>
        </div>

        {showConnectForm && <ColabComputeSettings compact />}

        <div className="grid gap-3 md:grid-cols-2">
          <Alert variant="warning">
            <AlertTitle className="flex items-center gap-2 text-xs font-semibold">
              <AlertTriangle className="size-4 shrink-0" aria-hidden />
              Always turn off Google Colab when you&apos;re done
            </AlertTitle>
            <AlertDescription className="text-xs">
              When finished labeling or training, go to Google Colab and click{" "}
              <strong className="font-medium text-foreground">Runtime → Disconnect and delete runtime</strong> (or stop Cell 4). This stops GPU quota drain and immediately shuts down the public tunnel to your Drive.
            </AlertDescription>
          </Alert>

          <Alert>
            <AlertTitle className="flex items-center gap-2 text-xs font-semibold">
              <ShieldCheck className="size-4 shrink-0 text-primary" aria-hidden />
              Your data stays private in your own Drive
            </AlertTitle>
            <AlertDescription className="text-xs">
              Your Worker URL and Bearer token stay only in your browser. Every user connects their own Colab session and Google Drive (<code className="font-mono text-foreground">MyDrive/Colab/supabox/</code>)—datasets are isolated per browser session and never shared.
            </AlertDescription>
          </Alert>
        </div>
      </CardContent>
    </Card>
  );
}
