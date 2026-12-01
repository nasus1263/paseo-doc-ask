import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clipContext,
  isJapanese,
  locate,
  normalize,
  parseJson,
  rubySegments,
  snapToWords,
  wordAt,
  systemPrompt,
  userPrompt,
  wordsLayout,
} from "../src/translate/logic.ts";

test("Japanese: kana in the passage or its context, or any kanji in the passage", () => {
  assert.equal(isJapanese("たべる", ""), true);
  assert.equal(isJapanese("カタカナ", ""), true);
  assert.equal(isJapanese("東京都", ""), true);
  assert.equal(isJapanese("中国", "这是中文"), true);
  assert.equal(isJapanese("word", "東京に行く"), true);
  assert.equal(isJapanese("word", "a plain sentence"), false);
  assert.equal(isJapanese("한국어", "한국어 문장"), false);
});

test("a drag inside words widens to whole words and drops spaces", () => {
  const text = "The quick brown fox jumps";
  const at = (a, b) => {
    const r = snapToWords(text, a, b);
    return text.slice(r.from, r.to);
  };
  assert.equal(at(5, 12), "quick brown");
  assert.equal(at(4, 9), "quick");
  assert.equal(at(3, 11), "quick brown");
  assert.equal(at(3, 10), "quick");
  assert.equal(at(17, 25), "fox jumps");
});

test("long context is cut around the passage", () => {
  const context = `${"a".repeat(5000)}TARGET${"b".repeat(5000)}`;
  const clipped = clipContext(context, "TARGET", 100);
  assert.equal(clipped.length, 100);
  assert.ok(clipped.includes("TARGET"));
  assert.equal(clipContext("short", "s", 100), "short");
});

test("stored passages are found again after the page shifts", () => {
  const record = { selected: "fox", from: 16, to: 19, prefix: "brown ", suffix: " jumps" };
  assert.deepEqual(locate("The quick brown fox jumps", record), { from: 16, to: 19 });
  assert.deepEqual(locate("NEW! The quick brown fox jumps", record), { from: 21, to: 24 });
  assert.deepEqual(locate("a fox and another fox here", { ...record, from: 18, to: 21 }), { from: 18, to: 21 });
  assert.equal(locate("no animals", record), null);
});

test("model answers parse with or without code fences", () => {
  assert.deepEqual(parseJson('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJson('Sure: {"a":1} done'), { a: 1 });
  assert.throws(() => parseJson("no json"));
});

test("answers are normalized; in_context equal to meaning becomes null", () => {
  const result = normalize({
    source_lang: "영어",
    meaning: "여우",
    in_context: "여우",
    words: [{ word: "fox", meaning: "여우", in_context: "", dictionary_form: { form: "" }, hanja: [{ char: "" }] }, { meaning: "x" }],
  });
  assert.equal(result.in_context, null);
  assert.equal(result.words.length, 1);
  assert.equal(result.words[0].dictionary_form, null);
  assert.deepEqual(result.words[0].hanja, []);
  assert.deepEqual(result.yomigana, []);
  assert.throws(() => normalize({}));
});

test("prompts carry the target language, and hanja glosses follow it", () => {
  assert.match(systemPrompt("한국어"), /먹을 식/);
  const english = systemPrompt("English");
  assert.match(english, /English로/);
  assert.doesNotMatch(english, /먹을 식"처럼/);
  assert.equal(userPrompt("span", "ctx"), "CONTEXT:\nctx\n\nSPAN:\nspan");
});

test("readings go over their kanji words, longest first", () => {
  assert.deepEqual(rubySegments("東京に行く", [{ kanji: "東", reading: "ひがし" }, { kanji: "東京", reading: "とうきょう" }, { kanji: "行", reading: "い" }]), [
    { text: "東京", reading: "とうきょう" },
    { text: "に" },
    { text: "行", reading: "い" },
    { text: "く" },
  ]);
});

test("word lists: the passage itself inline, a few open, many folded", () => {
  const w = (word) => ({ word, meaning: "", in_context: null, dictionary_form: null, hanja: [] });
  assert.equal(wordsLayout("fox", [w("fox")]), "inline");
  assert.equal(wordsLayout("the fox", [w("fox")]), "open");
  assert.equal(wordsLayout("a b c d", [w("a"), w("b"), w("c"), w("d")]), "folded");
  assert.equal(wordsLayout("x", []), "none");
});

test("a click picks the word at the caret", () => {
  const text = "The quick brown fox.";
  const at = (offset) => {
    const r = wordAt(text, offset);
    return r && text.slice(r.from, r.to);
  };
  assert.equal(at(4), "quick");
  assert.equal(at(6), "quick");
  assert.equal(at(9), "quick");
  assert.equal(at(19), "fox");
  assert.equal(at(0), "The");
  assert.equal(wordAt("a , b", 2), null);
  const ja = "東京に行きたいです。";
  assert.deepEqual(wordAt(ja, 1), { from: 0, to: 2 });
  assert.deepEqual(wordAt(ja, 3), { from: 3, to: 5 });
});
