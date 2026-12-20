import { ColabComputeSettings, ColabFilesBrowser } from "@/components/admin/colab-settings";
import { BlurFade } from "@/components/ui/blur-fade";

export default function ColabComputePage() {
  return (
    <div className="flex flex-col gap-6">
      <BlurFade>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Colab Compute</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Configure your Google Colab FastAPI worker, test the Cloudflare Tunnel connection, and inspect files stored in Google Drive.
        </p>
      </BlurFade>
      <ColabComputeSettings />
      <ColabFilesBrowser />
    </div>
  );
}
