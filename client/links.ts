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

/**
 * Clicking a link inside `host` to a folder or an HTML file opens it with the system instead of
 * Paseo: a folder in the file manager, an HTML file in the default browser. Targets are looked
 * up as written from each of `bases`, then under `root`; links nothing is found for keep Paseo's
 * behavior.
 */
export function useSystemLinkClicks(host: RefObject<unknown>, text: string, bases: string[], root: string) {
  const findFolders = useRpc(findFoldersRpc);
  const resolveFiles = useRpc(resolveLinksRpc);
  const openInSystem = useRpc(openInSystemRpc);
  const toast = useToast();
  const folderLinks = useMemo(() => extractFolderLinks(text), [text]);
  const htmlLinks = useMemo(
    () =>
      extractLinkTokens(text)
        .filter((token) => SYSTEM_OPENED_FILE.test(token.target.path))
        .map((token): FolderLink => ({ label: token.label, path: token.target.path })),
    [text],
  );
  const key =
    root && folderLinks.length + htmlLinks.length > 0 ? JSON.stringify([bases, root, folderLinks, htmlLinks]) : null;
  const targets = useRef(new Map<string, string>());

  useEffect(() => {
    targets.current = new Map();
    if (!key) return;
    let live = true;
    const folderPaths = [...new Set(folderLinks.map((link) => link.path))];
    const htmlPaths = [...new Set(htmlLinks.map((link) => link.path))];
    Promise.all([
      folderPaths.length > 0 ? findFolders({ bases, root, paths: folderPaths }) : { results: [] },
      htmlPaths.length > 0 ? resolveFiles({ bases, root, paths: htmlPaths }) : { results: [] },
    ]).then(
      ([folders, files]) => {
        if (!live) return;
        const found = new Map<string, string>();
        folderPaths.forEach((path, i) => {
          const folder = folders.results[i];
          if (folder) found.set(`d:${path}`, folder);
        });
        htmlPaths.forEach((path, i) => {
          const file = files.results[i];
          if (file?.status === "found") found.set(`f:${path}`, file.path);
        });
        for (const link of folderLinks) {
          const path = found.get(`d:${link.path}`);
          if (path) targets.current.set(shownText(link.label), path);
        }
        for (const link of htmlLinks) {
          const path = found.get(`f:${link.path}`);
          if (path) targets.current.set(shownText(link.label), path);
        }
      },
      (cause: unknown) => console.warn("[doc-ask] finding link targets failed", cause),
    );
    return () => {
      live = false;
    };
    // `key` covers bases, root, and the links.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, findFolders, resolveFiles]);

  useEffect(
    () =>
      interceptSystemLinkClicks(
        host.current,
        (shown) => targets.current.get(shownText(shown)) ?? null,
        (path) => {
          openInSystem({ path }).then(
            ({ opened }) => {
              if (!opened) toast.error(`열 수 없습니다: ${path}`);
            },
            () => toast.error(`열 수 없습니다: ${path}`),
          );
        },
      ),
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
