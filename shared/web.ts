import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Footnotes on web pages, made by the Chrome extension. A page is not a file the plugin can mark,
 * so its footnotes anchor to passages of the page text the way agent-message footnotes do, and
 * live in one plugin-owned comment file per page on the daemon.
 */

/** Reads a page's footnotes; empty when it has none. */
export const webNotesReadRpc = defineRpc({
  name: "doc-ask.web-notes.read",
  input: z.object({ url: z.string() }),
  output: z.object({ text: z.string() }),
});

/** Writes a page's footnotes if the file still holds `base`. */
export const webNotesWriteRpc = defineRpc({
  name: "doc-ask.web-notes.write",
  input: z.object({ url: z.string(), text: z.string(), base: z.string() }),
  output: z.object({ status: z.enum(["written", "conflict"]) }),
});

/** The page `url` names: the #fragment only scrolls within it, so it is dropped. */
export function pageUrl(url: string): string {
  const hash = url.indexOf("#");
  return hash === -1 ? url : url.slice(0, hash);
}

/** A short stable file name for page `url` (FNV-1a, two seeds). */
export function webNotesFileName(url: string): string {
  const hash = (seed: number) => {
    let h = seed >>> 0;
    for (let i = 0; i < url.length; i++) {
      h ^= url.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  };
  return `${hash(0x811c9dc5)}${hash(0x2b992ddf)}.comment.md`;
}

/**
 * The workspace web pages fall back to when no workspace of the reader's own fits them: a folder
 * of the plugin's, opened as a Paseo workspace, where the explainer runs as for any other.
 */
export const webWorkspaceRpc = defineRpc({
  name: "doc-ask.web-workspace",
  input: z.object({}),
  output: z.object({ workspaceId: z.string(), directory: z.string() }),
});
