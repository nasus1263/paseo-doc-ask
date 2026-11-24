import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPrompt } from "../server/explainer.ts";
import { pageUrl, webNotesFileName } from "../shared/web.ts";

test("a page drops its fragment", () => {
  assert.equal(pageUrl("https://a.dev/x?q=1#top"), "https://a.dev/x?q=1");
  assert.equal(pageUrl("https://a.dev/x"), "https://a.dev/x");
});

test("page file names are stable and distinct", () => {
  assert.equal(webNotesFileName("https://a.dev/x"), webNotesFileName("https://a.dev/x"));
  assert.notEqual(webNotesFileName("https://a.dev/x"), webNotesFileName("https://a.dev/y"));
  assert.match(webNotesFileName("https://a.dev/x"), /^[0-9a-f]{16}\.comment\.md$/);
});

test("a web question names the page, the workspace and the elements", () => {
  const prompt = buildPrompt(
    "agent-web-1",
    {
      workspaceId: "w",
      path: "web:https://a.dev/x",
      document: "본문",
      selection: "선택",
      mode: "term",
      elements: [
        { id: "card", tag: "div", ancestor: false },
        { id: "main", tag: "main", ancestor: true },
      ],
    },
    "",
    "C:/proj",
  );
  assert.match(prompt, /웹 페이지: https:\/\/a\.dev\/x/);
  assert.match(prompt, /워크스페이스 폴더: C:\/proj/);
  assert.match(prompt, /<elements>\n- #card <div>\n- #main <main> \(선택 부분을 감싸는 요소\)\n<\/elements>/);
  assert.ok(prompt.indexOf("<selection>") < prompt.indexOf("<elements>"));
});

test("a web question carries the reader's notes on the page", () => {
  const prompt = buildPrompt(
    "agent-web-2",
    {
      workspaceId: "w",
      path: "web:https://a.dev/x",
      document: "본문",
      selection: "선택",
      mode: "term",
      readerNotes: [
        { quote: "가\n나", comment: "예시로" },
        { quote: "다", comment: "" },
      ],
    },
    "",
    null,
  );
  assert.match(prompt, /<reader_notes>\n> 가\n> 나\n예시로\n> 다\n<\/reader_notes>/);
});

test("a document question carries no elements block", () => {
  const prompt = buildPrompt(
    "agent-doc-1",
    { workspaceId: "w", path: "C:/proj/a.md", document: "본문", selection: "선택", mode: "term" },
    "",
    null,
  );
  assert.match(prompt, /문서: C:\/proj\/a\.md/);
  assert.doesNotMatch(prompt, /<elements>/);
});
