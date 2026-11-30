import "server-only";
import { execFile } from "node:child_process";
import { access, constants, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { localPath } from "@/lib/local-paths";
import { dataRoot, setDataRoot } from "./store";

export type LocalFolders = { current: string; recent: string[] };

const RECENT = () => localPath(".supabox-folders.json");

async function readRecent(): Promise<string[]> {
  try {
    const list: unknown = JSON.parse(await readFile(RECENT(), "utf8"));
    return Array.isArray(list) ? list.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}

export async function localFolders(): Promise<LocalFolders> {
  const current = dataRoot();
  return { current, recent: (await readRecent()).filter((p) => p !== current) };
}

/** Switch to a folder: loads its datasets, or starts an empty one if it has none yet. */
export async function openFolder(dir: string): Promise<LocalFolders> {
  if (!path.isAbsolute(dir)) throw new Error("Use the full path, starting with /");
  const next = path.resolve(dir);
  const info = await stat(next).catch(() => null);
  if (info && !info.isDirectory()) throw new Error("That is a file, not a folder");
  if (!info) {
    // Only make the last part, so an unplugged drive or a typo is an error and not a new folder tree.
    await mkdir(next).catch(() => {
      throw new Error(`Cannot find ${next}. Is the drive plugged in?`);
    });
  }
  await access(next, constants.W_OK).catch(() => {
    throw new Error(`Cannot save to ${next}`);
  });
  const before = dataRoot();
  setDataRoot(next); // throws when its supabox.json is damaged, and keeps the old folder
  const recent = [next, before, ...(await readRecent())];
  await writeFile(RECENT(), JSON.stringify([...new Set(recent)].slice(0, 6), null, 1));
  return localFolders();
}

/** The Mac's own folder window. Null when cancelled. */
export async function pickFolder(): Promise<string | null> {
  if (process.platform !== "darwin") throw new Error("Type the folder path instead");
  try {
    const { stdout } = await promisify(execFile)("osascript", ["-e", "activate", "-e", 'POSIX path of (choose folder with prompt "Choose the Supabox data folder")'], { timeout: 300_000 });
    return stdout.trim() || null;
  } catch (e) {
    if (String((e as { stderr?: string }).stderr).includes("-128")) return null;
    throw new Error("Could not open the folder window. Type the folder path instead.");
  }
}
