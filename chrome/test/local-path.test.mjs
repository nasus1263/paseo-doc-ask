import assert from "node:assert/strict";
import { test } from "node:test";
import { localPathOf } from "../src/sidepanel/local-path.ts";

test("localPathOf takes absolute local paths from links and code", () => {
  assert.equal(localPathOf("C:\\Users\\U\\docs\\", "code"), "C:/Users/U/docs");
  assert.equal(localPathOf("C:/a/b.html#top", "link"), "C:/a/b.html");
  assert.equal(localPathOf("file:///C:/a%20b/x.html", "link"), "C:/a b/x.html");
  assert.equal(localPathOf("/home/u/site", "link"), "/home/u/site");
  assert.equal(localPathOf("~/notes", "code"), "~/notes");
  assert.equal(localPathOf("C:/a/b.ts:12-20", "code"), "C:/a/b.ts");
});

test("localPathOf ignores URLs, relative paths and code that is not a path", () => {
  assert.equal(localPathOf("https://x.y/z", "link"), null);
  assert.equal(localPathOf("#section", "link"), null);
  assert.equal(localPathOf("docs/a.md", "link"), null);
  assert.equal(localPathOf("console.log", "code"), null);
  assert.equal(localPathOf("a / b", "code"), null);
});
