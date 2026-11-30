// Supabox without Supabase: datasets, images, labels and models are saved in a folder.
//   npm run dev:local                                -> SUPABOX_DATA_DIR in .env.local, or ./data
//   npm run dev:local -- "/Volumes/My SSD/Supabox"   -> that folder
// Listens on this computer only, because local mode has no login.
import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
try {
  process.loadEnvFile(path.join(root, ".env.local"));
} catch {
  // no .env.local: fine, local mode needs no keys
}
// The folder last chosen in the app, unless one is given here or it is gone (drive unplugged).
let last;
try {
  last = JSON.parse(readFileSync(path.join(root, ".supabox-folders.json"), "utf8"))[0];
} catch {
  // none chosen yet
}
if (last && !existsSync(last)) {
  console.log(`  Last folder is not available: ${last}`);
  last = undefined;
}
const dir = path.resolve(root, process.argv[2] || last || process.env.SUPABOX_DATA_DIR || "data");
const volume = /^\/Volumes\/[^/]+/.exec(dir)?.[0];
try {
  if (volume) accessSync(volume); // an unplugged drive must not become a normal folder
  mkdirSync(dir, { recursive: true });
  accessSync(dir, constants.W_OK);
} catch {
  console.error(volume ? `Cannot use ${dir}. Is the drive plugged in?` : `Cannot write to ${dir}`);
  process.exit(1);
}

console.log(`\n  Supabox LOCAL MODE\n  Saving to: ${dir}\n  Open:      http://localhost:3000\n`);
const next = path.join(root, "node_modules", "next", "dist", "bin", "next");
const child = spawn(process.execPath, [next, "dev", "-p", "3000", "-H", "localhost"], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, NEXT_PUBLIC_SUPABOX_LOCAL: "1", SUPABOX_DATA_DIR: dir },
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code ?? 0));
