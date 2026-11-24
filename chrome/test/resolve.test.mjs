import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseWorkspace, filePath } from "../src/background/resolve.ts";

const workspaces = [
  { id: "ai", directory: "C:\\Users\\U\\Documents\\AI" },
  { id: "app", directory: "C:\\Users\\U\\Documents\\AI\\app\\" },
  { id: "posix", directory: "/home/u/site" },
];

test("file URLs become local paths", () => {
  assert.equal(filePath("file:///C:/Users/U/a%20b/x.html#top"), "C:/Users/U/a b/x.html");
  assert.equal(filePath("file:///home/u/x.html"), "/home/u/x.html");
  assert.equal(filePath("https://a.dev/"), null);
});

test("a file goes to the deepest workspace holding it, case-insensitively on Windows", () => {
  assert.deepEqual(chooseWorkspace("file:///c:/users/u/documents/AI/app/dist/index.html", [], workspaces), { id: "app", reason: "path" });
  assert.deepEqual(chooseWorkspace("file:///C:/Users/U/Documents/AI/notes.html", [], workspaces), { id: "ai", reason: "path" });
  assert.deepEqual(chooseWorkspace("file:///home/u/site/index.html", [], workspaces), { id: "posix", reason: "path" });
  assert.equal(chooseWorkspace("file:///C:/Users/U/Documents/AIX/a.html", [], workspaces), null);
});

test("the longest matching URL rule wins, before paths", () => {
  const rules = [
    { prefix: "http://localhost:3000/", workspaceId: "ai" },
    { prefix: "http://localhost:3000/docs/", workspaceId: "app" },
    { prefix: "file:///C:/Users/U/", workspaceId: "posix" },
    { prefix: "", workspaceId: "ai" },
  ];
  assert.deepEqual(chooseWorkspace("http://localhost:3000/docs/x", rules, workspaces), { id: "app", reason: "rule" });
  assert.deepEqual(chooseWorkspace("http://localhost:3000/", rules, workspaces), { id: "ai", reason: "rule" });
  assert.deepEqual(chooseWorkspace("file:///C:/Users/U/Documents/AI/a.html", rules, workspaces), { id: "posix", reason: "rule" });
  assert.equal(chooseWorkspace("https://example.com/", rules, workspaces), null);
});
