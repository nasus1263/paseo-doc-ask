import type { RpcInput } from "@getpaseo/plugin";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { webNotesFileName, type webNotesReadRpc, type webNotesWriteRpc } from "../shared/web";

/** Web page footnotes live in the plugin's own data directory, one comment file per page. */
function notesDirectory(): string {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  return join(home, "plugin-data", "paseo-doc-ask", "web");
}

function notesPath(url: string): string {
  return join(notesDirectory(), webNotesFileName(url));
}

async function readOrEmpty(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (cause) {
    if ((cause as { code?: string }).code === "ENOENT") return "";
    throw cause;
  }
}

export async function readWebNotes({ url }: RpcInput<typeof webNotesReadRpc>) {
  return { text: await readOrEmpty(notesPath(url)) };
}

export async function writeWebNotes({ url, text, base }: RpcInput<typeof webNotesWriteRpc>) {
  const path = notesPath(url);
  if ((await readOrEmpty(path)) !== base) return { status: "conflict" as const };
  await mkdir(notesDirectory(), { recursive: true });
  await writeFile(path, text, "utf8");
  return { status: "written" as const };
}
