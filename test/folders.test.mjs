import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { extractFolderLinks } from "../shared/links.ts";
import { findFolders, openInSystem } from "../server/folders.ts";

const slash = (path) => path.split(String.fromCharCode(92)).join("/");

test("folder candidates are local links and path-like code spans, whatever their names", () => {
  const text = [
    "폴더 [docs](docs/) 와 [설정](<../my%20dir>), 파일 [a](a.md#L3), 웹 [w](https://x.com/dir).",
    "코드 `src/client` 와 `C:\\Users\\me` 와 `a.ts` 와 `console.log` 와 `plain`.",
    "```",
    "[fenced](skip/)",
    "```",
  ].join("\n");
  assert.deepEqual(extractFolderLinks(text), [
    { label: "docs", path: "docs" },
    { label: "설정", path: "../my dir" },
    { label: "a", path: "a.md" },
    { label: "src/client", path: "src/client" },
    { label: "C:\\Users\\me", path: "C:/Users/me" },
  ]);
});

test("a folder is found as written from each base, then under the root; files are not folders", async () => {
  const root = slash(mkdtempSync(join(tmpdir(), "doc-ask-folders-")));
  mkdirSync(join(root, "docs/sub"), { recursive: true });
  mkdirSync(join(root, "top"), { recursive: true });
  mkdirSync(join(root, "v1.2"), { recursive: true });
  writeFileSync(join(root, "docs/file"), "");

  const { results } = await findFolders({
    bases: [`${root}/docs`],
    root,
    paths: ["sub", "top", "file", "nowhere", `${root}/docs`, "v1.2"],
  });
  assert.deepEqual(results, [`${root}/docs/sub`, `${root}/top`, null, null, `${root}/docs`, `${root}/v1.2`]);
});

test("only folders and HTML files open with the system; relative paths never do", async () => {
  const root = slash(mkdtempSync(join(tmpdir(), "doc-ask-open-")));
  writeFileSync(join(root, "notes.md"), "");
  assert.deepEqual(await openInSystem({ path: `${root}/notes.md` }), { opened: false });
  assert.deepEqual(await openInSystem({ path: `${root}/missing.html` }), { opened: false });
  assert.deepEqual(await openInSystem({ path: "page.html" }), { opened: false });
});

test("a path starting with ~ is looked up under the home folder", async () => {
  const root = slash(mkdtempSync(join(homedir(), ".doc-ask-home-")));
  mkdirSync(join(root, "sub"), { recursive: true });
  const written = `~/${slash(relative(homedir(), root))}/sub`;
  const { results } = await findFolders({ bases: ["C:/elsewhere"], root: "C:/elsewhere", paths: [written] });
  rmSync(root, { recursive: true, force: true });
  assert.deepEqual(results, [`${root}/sub`]);
});
