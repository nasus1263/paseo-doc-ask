import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import { type findFoldersRpc, type openInSystemRpc, SYSTEM_OPENED_FILE } from "../shared/links";

/** For each path, the first folder it names: as written, from each base, then under the root. */
export async function findFolders({ bases, root, paths }: RpcInput<typeof findFoldersRpc>) {
  const results: Array<string | null> = [];
  for (const written of paths) {
    const path = expandHome(written);
    const candidates = isAbsolute(path) ? [path] : [...bases, root].map((base) => join(base, path));
    let found: string | null = null;
    for (const candidate of candidates) {
      if (await isDirectory(candidate)) {
        found = resolve(candidate).replace(/\\/g, "/");
        break;
      }
    }
    results.push(found);
  }
  return { results };
}

/**
 * Opens an existing folder in Explorer, Finder, or the desktop's file manager, or an HTML file
 * with the default app for it.
 */
export async function openInSystem({ path }: RpcInput<typeof openInSystemRpc>) {
  if (!isAbsolute(path)) return { opened: false };
  const openable = SYSTEM_OPENED_FILE.test(path) ? await isFile(path) : await isDirectory(path);
  if (!openable) return { opened: false };
  const [command, args] =
    process.platform === "win32"
      ? ["explorer.exe", [resolve(path)]]
      : process.platform === "darwin"
        ? ["open", [path]]
        : ["xdg-open", [path]];
  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
  return { opened: true };
}

/** `path` with a leading `~` turned into the home folder. */
export function expandHome(path: string): string {
  return path === "~" || /^~[\\/]/.test(path) ? join(homedir(), path.slice(1)) : path;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
