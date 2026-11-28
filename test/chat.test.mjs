import assert from "node:assert/strict";
import { test } from "node:test";
import { PluginAttachmentItemSchema } from "@getpaseo/plugin";
import {
  anchorAt,
  anchorRange,
  annotateChat,
  answerAges,
  chatMarks,
  chatNotes,
  commentOnFootnote,
  directiveLabelsOf,
  directivesAttachment,
  sentDirectives,
  messageKey,
  markSent,
  paragraphAround,
  unsentComments,
  unsentDirectives,
} from "../shared/chat.ts";
import { setNoteMeta } from "../shared/markdown.ts";

test("messageKey hashes the text, ignoring surrounding whitespace", () => {
  assert.equal(messageKey("같은 글"), messageKey("\n같은 글\n"));
  assert.notEqual(messageKey("a"), messageKey("b"));
});

test("anchors point at the nth occurrence of a passage", () => {
  const text = "큐 하나, 큐 둘, 큐 셋";
  const range = { from: text.lastIndexOf("큐"), to: text.lastIndexOf("큐") + 1 };
  const anchor = anchorAt("m", text, range);
  assert.deepEqual(anchor, { message: "m", quote: "큐", occurrence: 2 });
  assert.deepEqual(anchorRange(text, anchor), range);
  assert.equal(anchorRange(text, { ...anchor, occurrence: 5 }), null);
});

test("annotateChat stores the anchor and chatMarks highlights only that message", () => {
  const text = "멱등성은 중요하다. 멱등성!";
  const from = text.lastIndexOf("멱등성");
  const first = annotateChat("", text, "m1", { from, to: from + 3 }, "설명", "멱등성", "답");
  assert.equal(first.id, "1");
  const [note] = chatNotes(first.comments);
  assert.deepEqual(note.meta.anchor, { message: "m1", quote: "멱등성", occurrence: 1 });
  assert.equal(note.passage, "멱등성");
  assert.equal(note.content, "**설명: 멱등성**\n\n답");

  const { body, marks } = chatMarks(text, "m1", chatNotes(first.comments));
  assert.equal(body, "멱등성은 중요하다. ⁣멱등성⁤!");
  assert.deepEqual(marks, [{ text: "멱등성", number: 1 }]);
  assert.equal(chatMarks(text, "other", chatNotes(first.comments)).body, text);
});

test("annotateChat replaces overlapping notes on the same message only", () => {
  const text = "abcdefgh";
  let comments = annotateChat("", text, "m1", { from: 0, to: 2 }, "설명", "ab", "A").comments;
  comments = annotateChat(comments, "zz", "m2", { from: 0, to: 2 }, "설명", "zz", "Z").comments;
  const next = annotateChat(comments, text, "m1", { from: 1, to: 4 }, "설명", "bcd", "B");
  assert.deepEqual(next.replaced, ["1"]);
  assert.deepEqual(
    chatNotes(next.comments).map((n) => [n.label, n.meta.anchor?.message]),
    [["2", "m2"], ["3", "m1"]],
  );
});

test("bookmark and memo keep the anchor", () => {
  const { comments } = annotateChat("", "hello", "m", { from: 0, to: 5 }, "설명", "hello", "A");
  const marked = setNoteMeta(comments, "1", { ...chatNotes(comments)[0].meta, bookmark: true });
  assert.deepEqual(chatNotes(marked)[0].meta, {
    bookmark: true,
    anchor: { message: "m", quote: "hello", occurrence: 0 },
  });
});

test("a comment keeps overlapping notes and both stay reachable", () => {
  const text = "멱등성은 중요하다.";
  const explained = annotateChat("", text, "m", { from: 0, to: 3 }, "설명", "멱등성", "AI 설명");
  const commented = annotateChat(explained.comments, text, "m", { from: 0, to: 9 }, "주석", "멱등성은 중요하다", "동의함", {
    comment: true,
  });
  assert.deepEqual(commented.replaced, []);
  const notes = chatNotes(commented.comments);
  assert.deepEqual(notes.map((n) => [n.label, n.meta.comment === true]), [["1", false], ["2", true]]);
  const { body, marks } = chatMarks(text, "m", notes);
  // The explanation keeps its yellow highlight, without a number; the instruction is painted on its own,
  // overlapping it, with no number.
  assert.equal(body, "⁡⁣멱등성⁤은 중요하다⁢.");
  assert.deepEqual(marks, [
    { text: "멱등성", number: 1 },
    { text: "멱등성은 중요하다", number: 2, comment: true },
  ]);
});

test("a highlight and an instruction ending at the same place add no number", () => {
  const text = "abc";
  let comments = annotateChat("", text, "m", { from: 0, to: 3 }, "설명", "abc", "A").comments;
  comments = annotateChat(comments, text, "m", { from: 1, to: 3 }, "설명", "bc", "B").comments;
  comments = annotateChat(comments, text, "m", { from: 2, to: 3 }, "지시", "c", "C", { comment: true }).comments;
  // "bc" replaced "abc" as footnote 1; the instruction ending at the same place adds no number.
  assert.equal(chatMarks(text, "m", chatNotes(comments)).body, "a⁣b⁡c⁤⁢");
});

test("explanations are numbered first and instructions after them", () => {
  const text = "abcdef";
  let comments = annotateChat("", text, "m", { from: 0, to: 2 }, "지시", "ab", "A", { comment: true }).comments;
  comments = annotateChat(comments, text, "m", { from: 3, to: 5 }, "설명", "de", "D").comments;
  assert.deepEqual(
    chatNotes(comments).map((n) => [n.label, n.number]),
    [["2", 1], ["1", 2]],
  );
  assert.equal(chatMarks(text, "m", chatNotes(comments)).body, "⁡ab⁢c⁣de⁤f");
});

test("unsentComments quotes only the reader's comments not sent yet, and markSent hides them", () => {
  const text = "멱등성은 중요하다. 캐시는 어렵다.";
  let comments = annotateChat("", text, "m", { from: 0, to: 3 }, "설명", "멱등성", "AI 설명").comments;
  comments = annotateChat(comments, text, "m", { from: 0, to: 3 }, "주석", "멱등성", "동의함", { comment: true }).comments;
  comments = annotateChat(comments, text, "m", { from: 11, to: 13 }, "주석", "캐시", "예시 필요", { comment: true }).comments;
  comments = annotateChat(comments, "다른 답", "other", { from: 0, to: 2 }, "주석", "다른", "무관", { comment: true }).comments;

  // "m" is the latest answer, "other" came three turns ago: oldest answer first.
  const answers = new Map([
    ["m", { text, turnsAgo: 1 }],
    ["other", { text: "다른 답", turnsAgo: 3 }],
  ]);
  const pending = unsentComments(chatNotes(comments), answers);
  assert.deepEqual(pending.labels, ["4", "2", "3"]);
  assert.deepEqual(pending.items, [
    { quote: "다른", comment: "무관", turnsAgo: 3 },
    { quote: "멱등성", comment: "동의함", turnsAgo: 1 },
    { quote: "캐시", comment: "예시 필요", turnsAgo: 1 },
  ]);
  assert.equal(
    pending.block,
    "### 3턴 전 답변\n\n> 다른 답\n>\n> 그 중:\n> > 다른\n\n무관\n\n### 직전 답변\n\n" +
      "> 멱등성은 중요하다. 캐시는 어렵다.\n>\n> 그 중:\n> > 멱등성\n\n동의함\n\n" +
      "> 멱등성은 중요하다. 캐시는 어렵다.\n>\n> 그 중:\n> > 캐시\n\n예시 필요",
  );

  // A list for switching them shows held-back ones too, in the same order.
  const heldBack = setNoteMeta(comments, "2", { ...chatNotes(comments).find((n) => n.label === "2").meta, excluded: true });
  assert.deepEqual(unsentComments(chatNotes(heldBack), answers).labels, ["4", "3"]);
  assert.deepEqual(
    unsentDirectives(chatNotes(heldBack), answers).map(({ label, turnsAgo }) => [label, turnsAgo]),
    [
      ["4", 3],
      ["2", 1],
      ["3", 1],
    ],
  );

  // Only the ones not sent yet go next time.
  const partly = markSent(comments, ["2", "3"]);
  assert.deepEqual(unsentComments(chatNotes(partly), answers).labels, ["4"]);
  const sent = markSent(comments, pending.labels);
  assert.equal(unsentComments(chatNotes(sent), answers), null);
});

test("directivesAttachment carries the header and the block, with an id that follows the text", () => {
  const pending = { block: "### 직전 답변\n\n> 캐시\n\n예시 필요", labels: ["3"], items: [{ quote: "캐시", comment: "예시 필요" }] };
  const item = directivesAttachment(pending);
  assert.ok(item.text.startsWith("[이전 답변에 대한 사용자 지시]"));
  assert.ok(item.text.endsWith(pending.block));
  assert.equal(item.identifier, "1개");
  assert.equal(PluginAttachmentItemSchema.safeParse(item).success, true);
  // Same directives, same chip; any change to what goes out gives a new one.
  assert.equal(directivesAttachment({ ...pending }).id, item.id);
  assert.notEqual(directivesAttachment({ ...pending, block: `${pending.block}!` }).id, item.id);
});

test("sentDirectives lists what a sent attachment carried, by its labels or by its text", () => {
  const text = "멱등성과 캐시";
  let comments = annotateChat("", text, "m", { from: 0, to: 3 }, "주석", "멱등성", "예시로", { comment: true }).comments;
  comments = annotateChat(comments, text, "m", { from: 5, to: 7 }, "주석", "캐시", "표로", { comment: true }).comments;
  const notes = chatNotes(comments);
  const answers = new Map([["m", { text, turnsAgo: 2 }]]);
  const pending = unsentComments(notes, answers);
  const item = directivesAttachment(pending);
  assert.deepEqual(directiveLabelsOf(item.url), ["1", "2"]);
  assert.equal(directiveLabelsOf("paseo-doc-ask:directives"), null);

  const byLabels = sentDirectives(notes, item.text, directiveLabelsOf(item.url));
  assert.deepEqual(byLabels, [
    { label: "1", quote: "멱등성", comment: "예시로", turnsAgo: 2 },
    { label: "2", quote: "캐시", comment: "표로", turnsAgo: 2 },
  ]);
  // Without labels, the instructions are found by their quoted words in the text.
  assert.deepEqual(sentDirectives(notes, item.text, null), byLabels);
  // Deleted instructions drop out.
  assert.deepEqual(sentDirectives(notes, item.text, ["2", "9"]).map((e) => e.label), ["2"]);
});

test("sentDirectives tells each answer's age as the sent message named it, not as it is now", () => {
  const older = "멱등성 설명";
  const newer = "캐시 설명";
  let comments = annotateChat("", older, "old", { from: 0, to: 3 }, "주석", "멱등성", "예시로", { comment: true }).comments;
  comments = annotateChat(comments, newer, "new", { from: 0, to: 2 }, "주석", "캐시", "표로", { comment: true }).comments;
  const notes = chatNotes(comments);
  const atSend = new Map([
    ["old", { text: older, turnsAgo: 3 }],
    ["new", { text: newer, turnsAgo: 1 }],
  ]);
  const item = directivesAttachment(unsentComments(notes, atSend));
  const ages = (labels) => sentDirectives(notes, item.text, labels).map(({ label, turnsAgo }) => [label, turnsAgo]);
  // Turns went by since; the list still names the ages the message went out with.
  assert.deepEqual(ages(directiveLabelsOf(item.url)), [
    ["1", 3],
    ["2", 1],
  ]);
  assert.deepEqual(ages(null), [
    ["1", 3],
    ["2", 1],
  ]);

  // A message that went out without the age keeps it unknown.
  const unknown = directivesAttachment(unsentComments(notes, new Map()));
  assert.deepEqual(
    sentDirectives(notes, unknown.text, directiveLabelsOf(unknown.url)).map((entry) => entry.turnsAgo),
    [undefined, undefined],
  );
});

test("an instruction on a footnote's passage goes out with its answer, quoting both passages", () => {
  const text = "멱등성은 중요하다.";
  const explained = annotateChat("", text, "m", { from: 0, to: 3 }, "설명", "멱등성", "같은 요청을 여러 번 보내도 결과가 같다.");
  const result = commentOnFootnote(explained.comments, explained.id, "여러 번 보내도", "예시로", { excluded: false });
  const note = chatNotes(result.comments).find((n) => n.label === result.id);
  assert.equal(note.meta.comment, true);
  assert.deepEqual(note.meta.footnote, { label: explained.id, title: "설명: 멱등성", quote: "여러 번 보내도" });
  assert.deepEqual(note.meta.anchor, chatNotes(explained.comments)[0].meta.anchor);

  const pending = unsentComments(chatNotes(result.comments), new Map([["m", { text, turnsAgo: 1 }]]));
  assert.deepEqual(pending.labels, [result.id]);
  // The footnote's paragraph goes with its passage; the answer's passage stays alone.
  assert.equal(
    pending.block,
    "### 직전 답변\n\n> 멱등성\n>\n> 각주(설명: 멱등성) 중:\n> > 같은 요청을 여러 번 보내도 결과가 같다.\n> >\n> > 그 중:\n> > > 여러 번 보내도\n\n예시로",
  );
  assert.deepEqual(pending.items, [{ quote: "여러 번 보내도", comment: "예시로", turnsAgo: 1 }]);
  // Painted in the side panel, not on the answer: the answer keeps only the explanation.
  assert.equal(chatMarks(text, "m", chatNotes(result.comments)).marks.filter((mark) => mark.comment).length, 0);
  // Only explanations take instructions on their passages.
  assert.equal(commentOnFootnote(result.comments, result.id, "예시", "x"), null);
  assert.equal(commentOnFootnote(result.comments, "99", "예시", "x"), null);
});

test("chatMarks marks instructions already sent so they are drawn apart", () => {
  const text = "멱등성과 캐시";
  let comments = annotateChat("", text, "m", { from: 0, to: 3 }, "주석", "멱등성", "예시로", { comment: true }).comments;
  comments = annotateChat(comments, text, "m", { from: 5, to: 7 }, "주석", "캐시", "표로", { comment: true }).comments;
  comments = markSent(comments, ["2"]);
  const marks = chatMarks(text, "m", chatNotes(comments)).marks;
  assert.deepEqual(
    marks.map(({ text, sent }) => ({ text, sent: sent === true })),
    [
      { text: "멱등성", sent: false },
      { text: "캐시", sent: true },
    ],
  );
});

test("unsentComments sends comments on answers of unknown age first", () => {
  let comments = annotateChat("", "옛 답", "old", { from: 0, to: 1 }, "주석", "옛", "옛 지시", { comment: true }).comments;
  comments = annotateChat(comments, "새 답", "new", { from: 0, to: 1 }, "주석", "새", "새 지시", { comment: true }).comments;
  const pending = unsentComments(chatNotes(comments), new Map([["new", { text: "새 답", turnsAgo: 1 }]]));
  // The old answer's text is not known, so its passage goes without a paragraph.
  assert.equal(
    pending.block,
    "### 이전 답변(시점 확인 안 됨)\n\n> 옛\n\n옛 지시\n\n### 직전 답변\n\n> 새 답\n>\n> 그 중:\n> > 새\n\n새 지시",
  );
});

test("answerAges counts user messages after each answer", () => {
  const ages = answerAges([
    { type: "assistant_message", text: "A" },
    { type: "user_message", text: "q1" },
    { type: "assistant_message", text: "B" },
    { type: "tool_call" },
    { type: "assistant_message", text: "C" },
    { type: "user_message", text: "q2" },
    { type: "assistant_message", text: "D" },
  ]);
  assert.deepEqual(
    ["A", "B", "C", "D"].map((text) => ages.get(messageKey(text))),
    [3, 2, 2, 1],
  );
});

test("an empty comment sends only its quoted passage", () => {
  const comments = annotateChat("", "멱등성은 중요하다.", "m", { from: 0, to: 3 }, "지시", "멱등성", "", { comment: true }).comments;
  const pending = unsentComments(chatNotes(comments), new Map([["m", { text: "멱등성은 중요하다.", turnsAgo: 1 }]]));
  assert.deepEqual(pending.items, [{ quote: "멱등성", comment: "", turnsAgo: 1 }]);
  assert.equal(pending.block, "### 직전 답변\n\n> 멱등성은 중요하다.\n>\n> 그 중:\n> > 멱등성");
});

test("paragraphAround takes the paragraph, list item or table row, cut around the passage", () => {
  const around = (text, quote) => {
    const from = text.indexOf(quote);
    return paragraphAround(text, { from, to: from + quote.length });
  };
  const text = [
    "## 남은 점",
    "- **아는 것도 검색합니다.** 매번 검색을 겁니다.",
    "  이어지는 줄.",
    "- 다음 항목",
    "",
    "| 케이스 | 결과 |",
    "|---|---|",
    "| 인사 | 0/4 |",
    "| 축제 | 4/4 |",
    "",
    "첫 줄",
    "둘째 줄",
  ].join("\n");
  assert.equal(around(text, "매번 검색을"), "- **아는 것도 검색합니다.** 매번 검색을 겁니다.\n  이어지는 줄.");
  assert.equal(around(text, "0/4"), "| 인사 | 0/4 |");
  assert.equal(around(text, "둘째"), "첫 줄\n둘째 줄");
  // The whole block selected: nothing to add.
  assert.equal(around(text, "- 다음 항목"), null);
  const long = `${"가".repeat(300)}중심${"나".repeat(300)}`;
  assert.equal(around(long, "중심"), `…${"가".repeat(200)}중심${"나".repeat(200)}…`);
});

test("unsentComments leaves out comments held back, until they are let go again", () => {
  const text = "멱등성은 중요하다. 캐시는 어렵다.";
  let comments = annotateChat("", text, "m", { from: 0, to: 3 }, "주석", "멱등성", "동의함", { comment: true }).comments;
  comments = annotateChat(comments, text, "m", { from: 11, to: 13 }, "주석", "캐시", "예시 필요", { comment: true }).comments;
  const answers = new Map([["m", { text, turnsAgo: 1 }]]);
  const meta = (label) => chatNotes(comments).find((note) => note.label === label).meta;

  comments = setNoteMeta(comments, "1", { ...meta("1"), excluded: true });
  assert.equal(meta("1").excluded, true);
  assert.deepEqual(unsentComments(chatNotes(comments), answers).labels, ["2"]);
  comments = setNoteMeta(comments, "2", { ...meta("2"), excluded: true });
  assert.equal(unsentComments(chatNotes(comments), answers), null);

  comments = setNoteMeta(comments, "1", { ...meta("1"), excluded: false });
  assert.equal(meta("1").excluded, undefined);
  assert.deepEqual(unsentComments(chatNotes(comments), answers).labels, ["1"]);
});

test("replaceFootnoteBody edits an instruction and keeps its follow-ups", async () => {
  const { replaceFootnoteBody, splitFollowUps, splitTitle } = await import("../shared/markdown.ts");
  const { chatNotes } = await import("../shared/chat.ts");
  const text = [
    "[^1]: **지시: 구절** <!-- doc-ask {\"comment\":true} -->",
    "",
    "    예전 지시",
    "",
    "    **질문: 왜**",
    "",
    "    답",
    "",
  ].join("\n");
  const next = replaceFootnoteBody(text, "1", "새 지시\n둘째 줄");
  const note = chatNotes(next)[0];
  const parts = splitFollowUps(note.content);
  assert.equal(splitTitle(parts[0]).body.trim(), "새 지시\n둘째 줄");
  assert.equal(parts.length, 2);
  assert.equal(note.meta.comment, true);
  assert.equal(chatNotes(replaceFootnoteBody(text, "1", "")).length, 1);
  assert.equal(replaceFootnoteBody(text, "9", "x"), null);
});

test("an instruction can start held back from the next message", () => {
  const text = "ab cd";
  const held = annotateChat("", text, "m1", { from: 0, to: 2 }, "지시", "ab", "고쳐", { comment: true, excluded: true });
  assert.equal(chatNotes(held.comments)[0].meta.excluded, true);
  const sent = annotateChat("", text, "m1", { from: 0, to: 2 }, "지시", "ab", "고쳐", { comment: true });
  assert.equal(chatNotes(sent.comments)[0].meta.excluded, undefined);
  // Only the reader's own comments are held back; an AI answer never is.
  const answer = annotateChat("", text, "m1", { from: 0, to: 2 }, "설명", "ab", "답", { excluded: true });
  assert.equal(chatNotes(answer.comments)[0].meta.excluded, undefined);
});
