import assert from "node:assert/strict";
import { test } from "node:test";
import { inlineImages, localImagePaths, mermaidAsVisuals, splitVisuals } from "../shared/visuals.ts";

test("splitVisuals separates closed svg and html blocks from Markdown", () => {
  const text = "앞 문단\n\n```svg\n<svg viewBox=\"0 0 1 1\"></svg>\n```\n\n| a | b |\n|---|---|\n\n~~~HTML\n<p>x</p>\n~~~\n뒤";
  assert.deepEqual(splitVisuals(text), [
    { kind: "markdown", text: "앞 문단\n" },
    { kind: "svg", code: '<svg viewBox="0 0 1 1"></svg>' },
    { kind: "markdown", text: "\n| a | b |\n|---|---|\n" },
    { kind: "html", code: "<p>x</p>" },
    { kind: "markdown", text: "뒤" },
  ]);
});

test("splitVisuals leaves other fences and unclosed blocks as Markdown", () => {
  const mermaid = "```mermaid\ngraph TD; A-->B\n```";
  assert.deepEqual(splitVisuals(mermaid), [{ kind: "markdown", text: mermaid }]);
  const streaming = "설명\n```html\n<canvas>";
  assert.deepEqual(splitVisuals(streaming), [{ kind: "markdown", text: streaming }]);
  // A shorter fence inside does not close a longer one.
  assert.deepEqual(splitVisuals("````html\n```\n````"), [{ kind: "html", code: "```" }]);
});

test("local images are listed and replaced; web and data images are kept", () => {
  const text = '![a](img/a.png) ![b](https://x/b.png) ![c](<C:/my dir/c.png> "t") ![a again](img/a.png)';
  assert.deepEqual(localImagePaths(text), ["img/a.png", "C:/my dir/c.png"]);
  const urls = new Map([["img/a.png", "data:image/png;base64,AA"]]);
  assert.equal(
    inlineImages(text, urls),
    '![a](data:image/png;base64,AA) ![b](https://x/b.png) ![c](<C:/my dir/c.png> "t") ![a again](data:image/png;base64,AA)',
  );
});

test("mermaidAsVisuals turns closed mermaid blocks into html visuals and leaves open ones", () => {
  const colors = { foreground: "#111", muted: "#666", border: "#ccc", surface: "#eee" };
  const text = "앞\n```mermaid\nflowchart LR\n  A[a<b] --> B\n```\n뒤\n~~~mermaid\ngraph TD";
  const segments = splitVisuals(mermaidAsVisuals(text, colors));
  assert.equal(segments.length, 3);
  assert.deepEqual(segments[0], { kind: "markdown", text: "앞" });
  assert.equal(segments[1].kind, "html");
  assert.match(segments[1].code, /<pre class="mermaid"[^>]*>flowchart LR\n {2}A\[a&lt;b\] --&gt; B<\/pre>/);
  assert.match(segments[1].code, /"primaryTextColor":"#111"/);
  assert.deepEqual(segments[2], { kind: "markdown", text: "뒤\n~~~mermaid\ngraph TD" });
});
