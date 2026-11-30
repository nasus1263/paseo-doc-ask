import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import {
  directoryOf,
  distinctPaths,
  extractFolderLinks,
  extractLinkTokens,
  findFoldersRpc,
  type Resolution,
  resolveLinksRpc,
  revealFolderRpc,
  rewriteLinks,
} from "../shared/links";
import { interceptFolderClicks } from "./web";

/**
 * Clicking a link to a folder inside `host` opens the folder in the system file manager instead
 * of Paseo's file explorer. Folders are looked up as written from each of `bases`, then under
 * `root`; links the daemon finds no folder for keep Paseo's behavior.
 */
export function useFolderLinkClicks(host: RefObject<unknown>, text: string, bases: string[], root: string) {
  const find = useRpc(findFoldersRpc);
  const reveal = useRpc(revealFolderRpc);
  const toast = useToast();
  const links = useMemo(() => extractFolderLinks(text), [text]);
  const key = root && links.length > 0 ? JSON.stringify([bases, root, links]) : null;
  const folders = useRef(new Map<string, string>());

  useEffect(() => {
    folders.current = new Map();
    if (!key) return;
    let live = true;
    const paths = [...new Set(links.map((link) => link.path))];
    find({ bases, root, paths }).then(
      ({ results }) => {
        if (!live) return;
        const byPath = new Map(paths.map((path, i) => [path, results[i] ?? null] as const));
        for (const link of links) {
          const folder = byPath.get(link.path);
          if (folder) folders.current.set(shownText(link.label), folder);
        }
      },
      (cause: unknown) => console.warn("[doc-ask] finding folders failed", cause),
    );
    return () => {
      live = false;
    };
    // `key` covers bases, root, and links.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, find]);

  useEffect(
    () =>
      interceptFolderClicks(
        host.current,
        (shown) => folders.current.get(shownText(shown)) ?? null,
        (path) => {
          reveal({ path }).then(
            ({ opened }) => {
              if (!opened) toast.error(`폴더를 열 수 없습니다: ${path}`);
            },
            () => toast.error(`폴더를 열 수 없습니다: ${path}`),
          );
        },
      ),
    [host, reveal, toast],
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
