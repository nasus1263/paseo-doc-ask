import { useRpc } from "@getpaseo/plugin/client";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import { imageReadRpc, inlineImages, localImagePaths, mermaidAsVisuals, splitVisuals } from "../shared/visuals";
import type { Theme } from "./doc-ask-panel";
import { mountVisualFrame } from "./web";

/**
 * An explanation with its visual aids: Markdown (tables, web images) drawn by Paseo, ```svg,
 * ```html and ```mermaid blocks drawn in a sandboxed frame, and images on local paths read
 * through the daemon. `bases` are the folders a relative image path is tried against, in order.
 */
export function RichMarkdown({ text, theme, bases }: { text: string; theme: Theme; bases: readonly string[] }) {
  const withImages = useLocalImages(text, bases);
  const c = theme.colors;
  const segments = useMemo(
    () =>
      splitVisuals(
        Platform.OS === "web"
          ? mermaidAsVisuals(withImages, {
              foreground: c.foreground,
              muted: c.foregroundMuted,
              // The card behind the frame is surface1 with a faint border; nodes need to stand out.
              border: c.foregroundMuted,
              surface: c.surface0,
            })
          : withImages,
      ),
    [withImages, c.foreground, c.foregroundMuted, c.surface0],
  );
  return (
    <>
      {segments.map((segment, i) =>
        segment.kind === "markdown" ? (
          <Markdown key={i}>{segment.text}</Markdown>
        ) : (
          <VisualFrame key={i} kind={segment.kind} code={segment.code} theme={theme} />
        ),
      )}
    </>
  );
}

function VisualFrame({ kind, code, theme }: { kind: "svg" | "html"; code: string; theme: Theme }) {
  const host = useRef<View>(null);
  useEffect(() => mountVisualFrame(host.current, kind, code, theme), [kind, code, theme]);
  if (Platform.OS !== "web") {
    return (
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
        {kind === "svg" ? "그림" : "시각 자료"}은 데스크톱과 웹에서만 표시됩니다.
      </Text>
    );
  }
  return <View ref={host} style={{ marginVertical: 6 }} />;
}

/**
 * `text` with images on local paths turned into URLs once the daemon has read them. On the web
 * they are blob: URLs, not the data URLs the daemon sends: Paseo's web Markdown parser copies
 * its text onto a small WASM stack, and a long data URL overflows it and leaves every Markdown
 * view in the app showing raw text until a reload.
 */
export function useLocalImages(text: string, bases: readonly string[]): string {
  const read = useRpc(imageReadRpc);
  const paths = useMemo(() => localImagePaths(text), [text]);
  const key = paths.length > 0 ? JSON.stringify([bases, paths]) : null;
  const [urls, setUrls] = useState<{ key: string; map: Map<string, string> } | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    const created: string[] = [];
    const revoke = () => created.splice(0).forEach((url) => URL.revokeObjectURL(url));
    const load = async (path: string) => {
      const { url } = await read({ path, bases: [...bases] });
      if (!url || Platform.OS !== "web") return url;
      const blobUrl = URL.createObjectURL(await (await fetch(url)).blob());
      created.push(blobUrl);
      return blobUrl;
    };
    Promise.all(paths.map((path) => load(path).catch(() => null))).then((results) => {
      // Cleanup already ran: drop what finished after it.
      if (!live) return revoke();
      const map = new Map<string, string>();
      results.forEach((url, i) => {
        if (url) map.set(paths[i]!, url);
      });
      setUrls({ key, map });
    });
    return () => {
      live = false;
      revoke();
    };
    // `key` covers bases and paths.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, read]);
  return urls && urls.key === key ? inlineImages(text, urls.map) : text;
}
