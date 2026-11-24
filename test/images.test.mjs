import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPrompt, withStoredImages } from "../server/explainer.ts";
import { annotateChat, chatNotes } from "../shared/chat.ts";
import { imageProblem, MAX_IMAGE_BYTES, MAX_IMAGES, parseDataUrl } from "../shared/image-limits.ts";
import { annotate, prepareFootnotes, setNoteMeta } from "../shared/markdown.ts";

const A = `${"a".repeat(64)}.png`;
const B = `${"b".repeat(64)}.jpg`;
const C = `${"c".repeat(64)}.webp`;

test("an instruction keeps its pasted images in its metadata", () => {
  const { comments } = annotateChat("", "멱등성은 중요하다.", "m", { from: 0, to: 3 }, "지시", "멱등성", "이 그림처럼", {
    comment: true,
    images: [A, B],
  });
  assert.match(comments, /"images":\["a{64}\.png","b{64}\.jpg"\]/);
  assert.deepEqual(chatNotes(comments)[0].meta.images, [A, B]);
});

test("an answer or an imageless comment stores no images", () => {
  const answer = annotateChat("", "abc", "m", { from: 0, to: 1 }, "설명", "a", "답", { images: [A] });
  assert.equal(chatNotes(answer.comments)[0].meta.images, undefined);
  const plain = annotateChat("", "abc", "m", { from: 0, to: 1 }, "지시", "a", "x", { comment: true, images: [] });
  assert.doesNotMatch(plain.comments, /images/);
});

test("removing every image drops the key; images alone keep the metadata", () => {
  const { comments } = annotateChat("", "abc", "m", { from: 0, to: 1 }, "지시", "a", "x", { comment: true, images: [A] });
  const note = chatNotes(comments)[0];
  const cleared = setNoteMeta(comments, note.label, { ...note.meta, images: [] });
  assert.doesNotMatch(cleared, /images/);
  const only = setNoteMeta("[^1]: **주석: a** x\n", "1", { images: [A] });
  assert.equal(prepareFootnotes("", only).notes[0].meta.images[0], A);
});

test("a document comment keeps its pasted images", () => {
  const doc = "멱등성은 중요하다.\n";
  const result = annotate(doc, "", { from: 0, to: 3 }, "주석", "멱등성", "그림 참고", { comment: true, images: [C] });
  assert.deepEqual(prepareFootnotes(result.doc, result.comments).notes[0].meta.images, [C]);
});

test("the prompt numbers the request's images, then each reader note's", () => {
  const prompt = buildPrompt(
    "agent-img-1",
    {
      workspaceId: "w",
      path: "web:https://a.dev/x",
      document: "본문",
      selection: "선택",
      mode: "question",
      question: "이건 뭐야?",
      images: [A, B],
      readerNotes: [
        { quote: "가", comment: "참고", images: [C] },
        { quote: "나", comment: "그림 없음" },
        { quote: "다", comment: "", images: [A, B] },
      ],
    },
    "",
    null,
  );
  assert.match(prompt, /<reader_notes>\n> 가\n참고\n\(첨부: 이미지 3\)\n> 나\n그림 없음\n> 다\n\(첨부: 이미지 4–5\)\n<\/reader_notes>/);
  assert.match(prompt, /이 요청에 이미지 1–2를 첨부했다/);
});

test("a request without images says nothing about them", () => {
  const prompt = buildPrompt(
    "agent-img-2",
    { workspaceId: "w", path: "C:/a.md", document: "본문", selection: "선택", mode: "term" },
    "",
    null,
  );
  assert.doesNotMatch(prompt, /이미지 \d/);
});

test("images that are gone are left out, so the numbers match what is sent", async () => {
  const stored = { [A]: { data: "QQ==", mimeType: "image/png" }, [C]: { data: "Qw==", mimeType: "image/webp" } };
  const { input, images } = await withStoredImages(
    {
      workspaceId: "w",
      path: "p",
      document: "d",
      selection: "s",
      mode: "term",
      images: [A, B],
      readerNotes: [{ quote: "q", comment: "c", images: [B, C] }],
    },
    async (id) => stored[id] ?? null,
  );
  assert.deepEqual(input.images, [A]);
  assert.deepEqual(input.readerNotes[0].images, [C]);
  assert.deepEqual(images.map((image) => image.mimeType), ["image/png", "image/webp"]);
});

test("pasted images are checked for type, size and count", () => {
  assert.equal(imageProblem("image/png", 10, 0), null);
  assert.match(imageProblem("image/bmp", 10, 0), /PNG/);
  assert.match(imageProblem("image/png", MAX_IMAGE_BYTES + 1, 0), /5MB/);
  assert.match(imageProblem("image/png", 10, MAX_IMAGES), /까지/);
  assert.deepEqual(parseDataUrl("data:image/png;base64,QUJD"), { mimeType: "image/png", data: "QUJD" });
  assert.equal(parseDataUrl("data:text/plain,hi"), null);
});
