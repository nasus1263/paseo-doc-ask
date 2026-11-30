import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { extractFolderLinks } from "../shared/links.ts";
import { findFolders, openInSystem } from "../server/folders.ts";

const slash = (path) => path.split(String.fromCharCode(92)).join("/");

test("folder candidates are links and path-like code spans that do not name files", () => {
  const text = [
    "폴더 [docs](docs/) 와 [설정](<../my%20dir>), 파일 [a](a.md), 웹 [w](https://x.com/dir).",
    "코드 `src/client` 와 `C:\\Users\\me` 와 `a.ts` 와 `console.log` 와 `plain`.",
    "```",
    "[fenced](skip/)",
    "```",
  ].join("\n");
  assert.deepEqual(extractFolderLinks(text), [
    { label: "docs", path: "docs" },
    { label: "설정", path: "../my dir" },
    { label: "src/client", path: "src/client" },
    { label: "C:\\Users\\me", path: "C:/Users/me" },
  ]);
});

test("a folder is found as written from each base, then under the root; files are not folders", async () => {
  const root = slash(mkdtempSync(join(tmpdir(), "doc-ask-folders-")));
  mkdirSync(join(root, "docs/sub"), { recursive: true });
  mkdirSync(join(root, "top"), { recursive: true });
  writeFileSync(join(root, "docs/file"), "");

  const { results } = await findFolders({
    bases: [`${root}/docs`],
    root,
    paths: ["sub", "top", "file", "nowhere", `${root}/docs`],
  });
  assert.deepEqual(results, [`${root}/docs/sub`, `${root}/top`, null, null, `${root}/docs`]);
});

test("only folders and HTML files open with the system; relative paths never do", async () => {
  const root = slash(mkdtempSync(join(tmpdir(), "doc-ask-open-")));
  writeFileSync(join(root, "notes.md"), "");
  assert.deepEqual(await openInSystem({ path: `${root}/notes.md` }), { opened: false });
  assert.deepEqual(await openInSystem({ path: `${root}/missing.html` }), { opened: false });
  assert.deepEqual(await openInSystem({ path: "page.html" }), { opened: false });
});
