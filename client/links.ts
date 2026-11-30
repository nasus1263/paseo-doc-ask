import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import {
  directoryOf,
  distinctPaths,
  extractFolderLinks,
  extractLinkTokens,
  findFoldersRpc,
  type FolderLink,
  openInSystemRpc,
  type Resolution,
  resolveLinksRpc,
  rewriteLinks,
  SYSTEM_OPENED_FILE,
} from "../shared/links";
import { interceptSystemLinkClicks } from "./web";

/** What clicking a link does: open its target with the system, or say nothing is there. */
type LinkAction = { kind: "system"; path: string } | { kind: "missing"; written: string };

/**
 * Checks what each link inside `host` points at before it is clicked: as written from each of
 * `bases`, then under `root`, and for files also by name in the workspace. A folder opens in the
 * file manager and an HTML file in the default browser; other files open in Paseo as before; a
 * link with nothing found only reports that it does not exist.
 */
export function useSystemLinkClicks(host: RefObject<unknown>, text: string, bases: string[], root: string) {
  const findFolders = useRpc(findFoldersRpc);
  const resolveFiles = useRpc(resolveLinksRpc);
  const openInSystem = useRpc(openInSystemRpc);
  const toast = useToast();
  const links = useMemo(
    () => [
      ...extractFolderLinks(text),
      ...extractLinkTokens(text).map((token): FolderLink => ({ label: token.label, path: token.target.path })),
    ],
    [text],
  );
  const key = root && links.length > 0 ? JSON.stringify([bases, root, links]) : null;
  const actions = useRef(new Map<string, LinkAction>());

  useEffect(() => {
    actions.current = new Map();
    if (!key) return;
    let live = true;
    // The RPCs take at most 500 paths; links past them keep Paseo's behavior.
    const paths = [...new Set(links.map((link) => link.path))].slice(0, 500);
    Promise.all([findFolders({ bases, root, paths }), resolveFiles({ bases, root, paths })]).then(
      ([folders, files]) => {
        if (!live) return;
        const byPath = new Map<string, LinkAction | "paseo">();
        paths.forEach((path, i) => {
          const folder = folders.results[i];
          const file = files.results[i];
          if (folder) byPath.set(path, { kind: "system", path: folder });
          else if (file?.status === "found")
            byPath.set(path, SYSTEM_OPENED_FILE.test(file.path) ? { kind: "system", path: file.path } : "paseo");
          else byPath.set(path, { kind: "missing", written: path });
        });
        const next = new Map<string, LinkAction>();
        const toPaseo = new Set<string>();
        for (const link of links) {
          const label = shownText(link.label);
          const action = byPath.get(link.path);
          // One label can be written for several links; a found target wins over a missing one.
          if (action === "paseo") toPaseo.add(label);
          else if (action && (action.kind === "system" || !next.has(label))) next.set(label, action);
        }
        for (const label of toPaseo) if (next.get(label)?.kind === "missing") next.delete(label);
        actions.current = next;
      },
      (cause: unknown) => console.warn("[doc-ask] checking link targets failed", cause),
    );
    return () => {
      live = false;
    };
    // `key` covers bases, root, and the links.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, findFolders, resolveFiles]);

  useEffect(
    () =>
      interceptSystemLinkClicks(host.current, (shown) => {
        const action = actions.current.get(shownText(shown));
        if (!action) return null;
        if (action.kind === "missing") return () => toast.error(`존재하지 않는 경로입니다: ${action.written}`);
        const { path } = action;
        return () => {
          openInSystem({ path }).then(
            ({ opened }) => {
              if (!opened) toast.error(`열 수 없습니다: ${path}`);
            },
            () => toast.error(`열 수 없습니다: ${path}`),
          );
        };
      }),
    [host, openInSystem, toast],
  );
}

/** A link label as it reads on screen: without Markdown emphasis or code marks. */
function shownText(label: string): string {
  return label.replace(/[`*_~]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * `text` with its file links pointed at the files they mean. Paseo resolves a link in this panel
 * against the workspace root, while documents usually link relative to their own folder; the
 * daemon tries the document's folder, the workspace root, and then a search by file name. Until
 * it answers, the text is returned as written.
 */
export function useLinkedMarkdown(text: string | null, documentPath: string, root: string | null): string | null {
  const base = directoryOf(documentPath);
  const workspaceRoot = root || base;
  return useResolvedMarkdown(text, [base, workspaceRoot], workspaceRoot);
}

/**
 * `text` with its file links pointed at the files they mean: as written relative to each of
 * `bases`, then under the workspace `root`, then by file name in it. Until the daemon answers,
 * or without a root, the text is returned as written.
 */
export function useResolvedMarkdown(text: string | null, bases: string[], root: string): string | null {
  const resolve = useRpc(resolveLinksRpc);
  const tokens = useMemo(() => (text === null ? [] : extractLinkTokens(text)), [text]);
  const paths = useMemo(() => distinctPaths(tokens), [tokens]);
  const key = root && paths.length > 0 ? JSON.stringify([bases, root, paths]) : null;
  const [resolved, setResolved] = useState<{ key: string; results: Resolution[] } | null>(null);

  useEffect(() => {
    if (!key) return;
    let live = true;
    resolve({ bases, root, paths }).then(
      ({ results }) => {
        if (live) setResolved({ key, results });
      },
      (cause: unknown) => console.warn("[doc-ask] resolving links failed", cause),
    );
    return () => {
      live = false;
    };
    // `key` covers bases, root, and paths.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, resolve]);

  return useMemo(() => {
    if (text === null || !resolved || resolved.key !== key) return text;
    const byPath = new Map(paths.map((path, index) => [path, resolved.results[index]!] as const));
    return rewriteLinks(text, tokens, byPath, root);
  }, [text, tokens, paths, resolved, key, root]);
}
