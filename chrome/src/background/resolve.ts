/**
 * Which workspace a page's questions go to in 자동 mode: a URL rule of the reader's, else for a
 * file the workspace whose folder holds it, else none (the caller falls back to the plugin's web
 * workspace). Pure, so it can be tested without a browser.
 */

export interface UrlRule {
  /** A URL prefix, such as `http://localhost:3000/` or `https://docs.example.com/`. */
  prefix: string;
  workspaceId: string;
}

export interface WorkspaceDir {
  id: string;
  directory: string;
}

export type Choice = { id: string; reason: "rule" | "path" };

/** A folder path in one form for comparison: forward slashes, no trailing slash, lower case on Windows. */
function normalizePath(path: string): string {
  const slashed = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[a-z]:/i.test(slashed) ? slashed.toLowerCase() : slashed;
}

/** The local path of a `file:` URL: `file:///C:/a%20b/x.html` → `C:/a b/x.html`. */
export function filePath(url: string): string | null {
  if (!url.startsWith("file://")) return null;
  let path = decodeURIComponent(url.slice("file://".length).replace(/[?#].*$/, ""));
  if (/^\/[a-z]:/i.test(path)) path = path.slice(1);
  return path;
}

export function chooseWorkspace(url: string, rules: readonly UrlRule[], workspaces: readonly WorkspaceDir[]): Choice | null {
  let rule: UrlRule | null = null;
  for (const candidate of rules) {
    const prefix = candidate.prefix.trim();
    if (prefix && candidate.workspaceId && url.startsWith(prefix) && (!rule || prefix.length > rule.prefix.trim().length)) {
      rule = candidate;
    }
  }
  if (rule) return { id: rule.workspaceId, reason: "rule" };

  const path = filePath(url);
  if (path === null) return null;
  const file = normalizePath(path);
  let best: WorkspaceDir | null = null;
  let bestLength = -1;
  for (const workspace of workspaces) {
    const folder = normalizePath(workspace.directory);
    if (folder && file.startsWith(`${folder}/`) && folder.length > bestLength) {
      best = workspace;
      bestLength = folder.length;
    }
  }
  return best ? { id: best.id, reason: "path" } : null;
}
