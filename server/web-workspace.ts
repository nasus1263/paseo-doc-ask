import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** The folder of the web pages' fallback workspace. */
function webWorkspaceDirectory(): string {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  return join(home, "plugin-data", "paseo-doc-ask", "doc-ask-web");
}

/** Opens (creating on first use) the web pages' fallback workspace. */
export async function openWebWorkspace(_input: unknown, { paseo }: PluginHandlerContext) {
  const directory = webWorkspaceDirectory();
  await mkdir(directory, { recursive: true });
  const workspace = await paseo.workspaces.open({ cwd: directory });
  return { workspaceId: workspace.id, directory };
}
