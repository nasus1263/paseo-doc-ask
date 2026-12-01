import DOMPurify from "dompurify";
import { marked } from "marked";
import { useEffect, useMemo, useRef, useState } from "react";
import { splitVisuals } from "../../../shared/visuals";
import { localPathOf } from "./local-path";

/**
 * Draws an answer as the plugin's notes panel does: Markdown with tables and Mermaid diagrams,
 * and ```svg / ```html visual aids in a sandboxed frame whose scripts cannot reach the extension.
 */

export function Markdown({ text }: { text: string }) {
  const segments = useMemo(() => splitVisuals(text), [text]);
  return (
    <div className="markdown">
      {segments.map((segment, index) =>
        segment.kind === "markdown" ? (
          <MarkdownBlock key={index} text={segment.text} />
        ) : (
          <VisualFrame key={index} kind={segment.kind} code={segment.code} />
        ),
      )}
    </div>
  );
}

function MarkdownBlock({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => {
    const raw = marked.parse(text, { async: false, gfm: true, breaks: false }) as string;
    return DOMPurify.sanitize(raw);
  }, [text]);
  useEffect(() => {
    // Path-like code opens on a click (the panel listens), so it looks like a link.
    for (const code of ref.current?.querySelectorAll<HTMLElement>(":not(pre) > code") ?? []) {
      if (localPathOf(code.textContent ?? "", "code")) code.classList.add("path");
    }
  }, [html]);
  useEffect(() => {
    const blocks = ref.current?.querySelectorAll<HTMLElement>("pre > code.language-mermaid");
    if (!blocks?.length) return;
    let cancelled = false;
    void import("mermaid").then(async ({ default: mermaid }) => {
      mermaid.initialize({ startOnLoad: false, theme: dark() ? "dark" : "default", securityLevel: "strict" });
      for (const code of blocks) {
        if (cancelled) return;
        try {
          const { svg } = await mermaid.render(`m${Math.random().toString(36).slice(2)}`, code.textContent ?? "");
          const figure = document.createElement("div");
          figure.className = "mermaid";
          figure.innerHTML = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true, html: true } });
          code.parentElement?.replaceWith(figure);
        } catch {
          // A diagram still being written, or one Mermaid cannot read, stays as code.
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [html]);
  return <div ref={ref} dangerouslySetInnerHTML={{ __html: html }} />;
}

function dark(): boolean {
  return matchMedia("(prefers-color-scheme: dark)").matches;
}

/** Theme colours handed to visual aids as CSS variables, as the plugin does. */
function themeVars(): Record<string, string> {
  return dark()
    ? { fg: "#e6edf3", muted: "#9198a1", accent: "#4c8bf5", border: "#3d444d", surface: "#1f2329", bg: "#0d1117" }
    : { fg: "#1f2328", muted: "#57606a", accent: "#2f6fe0", border: "#d0d7de", surface: "#f6f8fa", bg: "#ffffff" };
}

const MAX_FRAME_HEIGHT = 560;

function VisualFrame({ kind, code }: { kind: "svg" | "html"; code: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow) return;
      const data = event.data as { type?: string; height?: number };
      if (data.type === "ready") frame.contentWindow?.postMessage({ type: "render", kind, code, vars: themeVars() }, "*");
      if (data.type === "height" && typeof data.height === "number") setHeight(Math.min(Math.ceil(data.height), MAX_FRAME_HEIGHT));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [kind, code]);
  return <iframe ref={ref} className="visual" src="sandbox.html" style={{ height }} title={kind} />;
}
