import "server-only";
import path from "node:path";
import { LOCAL_MODE } from "@/lib/local/mode";
import { datasetDir } from "@/lib/local/store";
import { localPath } from "@/lib/local-paths";

/** Where a dataset's trained model lives: models/<id> normally, data/<dataset>/trained in local mode. */
export function modelDir(datasetId: string): string {
  return LOCAL_MODE ? path.join(datasetDir(datasetId), "trained") : localPath("models", datasetId.toLowerCase());
}
