"use client";

import { useState } from "react";
import { ChevronRight, CircleHelp, Cloud, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
        {n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2 pt-0.5">
        <h3 className="font-semibold leading-tight">{title}</h3>
        <div className="flex flex-col gap-2 text-sm text-muted-foreground">{children}</div>
      </div>
    </li>
  );
}

const code = "whitespace-nowrap rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground";
const b = "text-foreground";

export function TestGuide({ hasModel }: { hasModel: boolean }) {
  const [tab, setTab] = useState<"first" | "again">(hasModel ? "again" : "first");
  return (
    <Dialog onOpenChange={(open) => open && setTab(hasModel ? "again" : "first")}>
      <DialogTrigger asChild>
        <Button variant="outline" size="lg" className="md:h-10">
          <CircleHelp aria-hidden />
          How to use
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl grid-cols-[minmax(0,1fr)] gap-6">
        <DialogHeader>
          <DialogTitle>Train and test on Google Colab</DialogTitle>
          <DialogDescription>
            Run the Colab Worker notebook once per session for free GPU training and Google Drive storage, then test your ONNX model in the browser.
          </DialogDescription>
        </DialogHeader>

        <Tabs value={tab} onValueChange={(v) => setTab(v as "first" | "again")} className="gap-6">
          <TabsList aria-label="Guide" className="grid w-full grid-cols-2">
            <TabsTrigger value="first"><Cloud aria-hidden />Connect Colab</TabsTrigger>
            <TabsTrigger value="again"><RotateCcw aria-hidden />Retrain</TabsTrigger>
          </TabsList>

          <TabsContent value="first" className="flex flex-col gap-6">
            <p className="text-sm text-muted-foreground">No local Python setup needed. Everything runs in Google Colab and persists in Google Drive.</p>
            <ol className="flex flex-col gap-6">
              <Step n={1} title="Start colab_worker.ipynb in Google Colab">
                <p>
                  Upload <code className={code}>colab_worker.ipynb</code> to Google Colab, switch runtime to <strong className={b}>T4 GPU</strong>, and run all cells.
                </p>
                <p>
                  Approve Google Drive access. Files are stored under <code className={code}>/content/drive/MyDrive/Colab/supabox/</code>.
                </p>
              </Step>
              <Step n={2} title="Paste the Cloudflare Tunnel URL and API Token">
                <p>
                  Copy the printed <code className={code}>https://…trycloudflare.com</code> URL and Bearer <strong className={b}>API Token</strong> into{" "}
                  <strong className={b}>Admin → Colab Compute</strong> and click <strong className={b}>Test Connection</strong>.
                </p>
              </Step>
              <Step n={3} title="Click Train on Colab">
                <p>
                  Choose Quick (25), Normal (50), or Thorough (100) epochs and click <strong className={b}>Train on Colab</strong>. Progress updates live and saves{" "}
                  <code className={code}>best.onnx</code> in Google Drive <code className={code}>models/</code>.
                </p>
              </Step>
              <Step n={4} title="Test on a photo or live camera">
                <p>
                  Once finished, the ONNX model downloads automatically to the browser. Try <strong className={b}>Photo</strong> or <strong className={b}>Live camera</strong> and adjust the confidence slider.
                </p>
              </Step>
            </ol>
          </TabsContent>

          <TabsContent value="again" className="flex flex-col gap-6">
            <p className="text-sm text-muted-foreground">
              Labeled more images or corrected boxes? Retrain directly without exporting a zip.
            </p>
            <ol className="flex flex-col gap-6">
              <Step n={1} title="Verify the Colab tunnel is online">
                <p>
                  If your Colab session restarted, re-run <code className={code}>colab_worker.ipynb</code> and paste the new Cloudflare Tunnel URL in{" "}
                  <strong className={b}>Colab Compute Settings</strong>. Your previous images and models remain safe in Google Drive.
                </p>
              </Step>
              <Step n={2} title="Click Train again">
                <p>
                  Colab rebuilds the YOLO dataset from your latest Postgres labels and Drive images, trains on GPU, and overwrites{" "}
                  <code className={code}>models/&lt;dataset&gt;/best.onnx</code>.
                </p>
              </Step>
              <Step n={3} title="Test the updated model">
                <p>
                  The new model loads automatically when training completes (or click <strong className={b}>Reload Drive model</strong>).
                </p>
              </Step>
            </ol>
          </TabsContent>
        </Tabs>

        <details className="group rounded-xl border border-border text-sm">
          <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-4 font-semibold outline-none focus-visible:ring-[3px] focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 text-muted-foreground transition-transform duration-150 group-open:rotate-90" aria-hidden />
            Troubleshooting
          </summary>
          <ul className="list-disc space-y-2 px-4 pb-4 pl-9 text-muted-foreground">
            <li><strong className={b}>Tunnel offline / timed out:</strong> Colab runtimes sleep after inactivity. Re-run the notebook and paste the new <code className={code}>trycloudflare.com</code> URL.</li>
            <li><strong className={b}>401 Invalid API token:</strong> Make sure the Bearer token in Colab Compute Settings matches the token printed by the active notebook cell.</li>
            <li><strong className={b}>Shows CPU (WASM), not WebGPU:</strong> Use Chrome or Edge for fastest live camera inference; Safari still works via WASM.</li>
            <li><strong className={b}>Camera blocked:</strong> Allow camera access in your browser&apos;s address bar, then click Start camera again.</li>
          </ul>
        </details>
      </DialogContent>
    </Dialog>
  );
}
