/**
 * The sandboxed page that draws one ```svg or ```html visual aid. It runs on a unique origin with
 * its own CSP, so the aid's scripts (and CDN libraries) run without reaching the extension.
 */

interface Render {
  type: "render";
  kind: "svg" | "html";
  code: string;
  vars: Record<string, string>;
}

window.addEventListener("message", (event: MessageEvent) => {
  const data = event.data as Render;
  if (data?.type !== "render") return;
  const vars = Object.entries(data.vars)
    .map(([name, value]) => `--${name}:${value};`)
    .join("");
  const head = `<meta charset="utf-8"><style>:root{${vars}color-scheme:light dark}html,body{margin:0;background:transparent;color:var(--fg);font:13px/1.5 system-ui,sans-serif}.svg svg{width:100%;height:auto;display:block}</style>`;
  const reporter =
    "<script>(()=>{const post=()=>parent.postMessage({type:'height',height:document.documentElement.scrollHeight},'*');" +
    "new ResizeObserver(post).observe(document.documentElement);addEventListener('load',post);post();})()</" +
    "script>";
  const body = data.kind === "svg" ? `<div class="svg">${data.code}</div>` : data.code;
  document.open();
  document.write(`<!doctype html><html><head>${head}</head><body>${body}${reporter}</body></html>`);
  document.close();
});

parent.postMessage({ type: "ready" }, "*");
