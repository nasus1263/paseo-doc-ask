/**
 * The local-LLM 풀이 (from ming_helper's explain extension): pure helpers shared by the content
 * script, the background worker and the history page, kept DOM-free so they run under node:test.
 */

export interface DictionaryForm {
  form: string;
  reading: string;
  meaning: string;
}

export interface Word {
  word: string;
  meaning: string;
  in_context: string | null;
  dictionary_form: DictionaryForm | null;
  hanja: { char: string; gloss: string }[];
}

export interface Explanation {
  source_lang: string;
  meaning: string;
  /** Null when it would only repeat `meaning`. */
  in_context: string | null;
  words: Word[];
  yomigana: { kanji: string; reading: string }[];
}

/** One 풀이 kept in the history database. */
export interface TranslationRecord {
  id?: number;
  /** The page, without its #fragment. */
  url: string;
  title: string;
  /** The passage as it is in the page text, at `from`–`to`. */
  selected: string;
  /** The one element's text sent with it. */
  context: string;
  from: number;
  to: number;
  /** Page text around the passage, to find it again when the page shifted. */
  prefix: string;
  suffix: string;
  sourceLang: string;
  targetLang: string;
  result: Explanation;
  trigger: "button" | "mode";
  model: string;
  createdAt: number;
}

export interface LlmSettings {
  baseUrl: string;
  model: string;
  apiKey: string;
  targetLang: string;
}

export const DEFAULT_LLM: LlmSettings = { baseUrl: "http://127.0.0.1:8000/v1", model: "", apiKey: "", targetLang: "한국어" };

/** Most context sent with a passage, as ming_helper's EXPLAIN_CONTEXT_MAX_CHARS. */
export const CONTEXT_MAX = 4000;
/** Page text kept on each side of a passage to find it again. */
export const AFFIX = 32;

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HAN = /\p{Script=Han}/u;

/**
 * Whether a passage is read as Japanese: kana in it or around it, or any kanji in it. Japanese
 * has no spaces between words, so it is selected by character, never snapped to words.
 */
export function isJapanese(selected: string, context: string): boolean {
  return KANA.test(selected) || KANA.test(context) || HAN.test(selected);
}

/** `from`–`to` of `text` widened to whole words, with surrounding spaces dropped. */
export function snapToWords(text: string, from: number, to: number): { from: number; to: number } {
  while (from < to && /\s/.test(text[from])) from++;
  while (to > from && /\s/.test(text[to - 1])) to--;
  if (from >= to) return { from, to };
  // Segment a window around the passage only: pages can be long.
  const start = Math.max(0, from - 64);
  const end = Math.min(text.length, to + 64);
  const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
  for (const { segment, index, isWordLike } of segmenter.segment(text.slice(start, end))) {
    if (!isWordLike) continue;
    const a = start + index;
    const b = a + segment.length;
    if (a < from && b > from) from = a;
    if (a < to && b > to) to = b;
  }
  return { from, to };
}

/**
 * The word at a caret `offset` of `text` (a click): the word holding the character after it,
 * else the one ending there. Null on spaces and punctuation.
 */
export function wordAt(text: string, offset: number): { from: number; to: number } | null {
  const start = Math.max(0, offset - 64);
  const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
  let before: { from: number; to: number } | null = null;
  for (const { segment, index, isWordLike } of segmenter.segment(text.slice(start, Math.min(text.length, offset + 64)))) {
    const from = start + index;
    const to = from + segment.length;
    if (!isWordLike) continue;
    if (from <= offset && offset < to) return { from, to };
    if (to === offset) before = { from, to };
  }
  return before;
}

/** At most `max` characters of `context`, centered on `selected` when it is too long. */
export function clipContext(context: string, selected: string, max = CONTEXT_MAX): string {
  if (context.length <= max) return context;
  const at = Math.max(0, context.indexOf(selected));
  const from = Math.max(0, Math.min(at + selected.length / 2 - max / 2, context.length - max));
  return context.slice(Math.round(from), Math.round(from) + max);
}

/**
 * Where a stored passage is in `text` now: at its offsets when they still hold it, else by its
 * surrounding text, else its occurrence nearest the old offset. Null when it is gone.
 */
export function locate(text: string, record: Pick<TranslationRecord, "selected" | "from" | "to" | "prefix" | "suffix">): { from: number; to: number } | null {
  const { selected } = record;
  if (!selected) return null;
  if (text.slice(record.from, record.to) === selected) return { from: record.from, to: record.to };
  const whole = text.indexOf(record.prefix + selected + record.suffix);
  if (whole !== -1) return { from: whole + record.prefix.length, to: whole + record.prefix.length + selected.length };
  let best = -1;
  for (let i = text.indexOf(selected); i !== -1; i = text.indexOf(selected, i + 1)) {
    if (best === -1 || Math.abs(i - record.from) < Math.abs(best - record.from)) best = i;
  }
  return best === -1 ? null : { from: best, to: best + selected.length };
}

function hanjaFormat(targetLang: string): string {
  return /^(한국어|korean|ko)$/i.test(targetLang.trim())
    ? '글자마다 한국 한자음 기준 훈(뜻)과 음(소리)을 "먹을 식"처럼 한 칸 띄워 "gloss"에 적는다'
    : `글자마다 그 글자의 뜻을 ${targetLang}로 짧게 "gloss"에 적는다`;
}

/** The 풀이 prompt: ming_helper's _SPAN_FROM_SOURCE_SYSTEM, with the target language and yomigana. */
export function systemPrompt(targetLang: string): string {
  const lang = targetLang.trim() || DEFAULT_LLM.targetLang;
  return `너는 글에 나온 표현 하나의 뜻을 짚어주는 도우미다.

입력으로 CONTEXT(그 표현이 쓰인 글)와 SPAN(사용자가 고른 표현)이 주어진다.

아래 키만 가진 JSON 객체 하나만 출력한다. 다른 텍스트나 코드블록 표시는 붙이지 않는다.

{
  "source_lang": "SPAN의 언어 (${lang}로 적는다)",
  "meaning": "SPAN의 ${lang} 번역. 낱말 하나면 그 일반적인(사전적) 뜻",
  "in_context": "CONTEXT의 이 자리에서의 의미, 또는 null",
  "words": [
    {
      "word": "SPAN 안의 낱말",
      "meaning": "그 낱말의 일반적인 뜻",
      "in_context": "이 맥락에서의 의미, 또는 null",
      "dictionary_form": {"form": "사전형(기본형)", "reading": "사전형을 읽는 법", "meaning": "사전형의 뜻"},
      "hanja": [{"char": "한자 한 글자", "gloss": "뜻"}]
    }
  ],
  "yomigana": [{"kanji": "SPAN에 등장하는 일본어 한자 단어", "reading": "그 단어의 히라가나 요미가나"}]
}

모든 설명은 ${lang}로, 두 줄 이내로 짧게 쓴다. 마크다운 기호(**, \`, # 등)는 쓰지 않는다.
"in_context" 는 "meaning" 과 같은 내용이 되면 null로 둔다. 다를 때만 이 글에서 실제로
무엇을 가리키는지를 적는다. "words" 안의 "in_context"도 그 낱말의 "meaning"과 같으면 null.

"words" 는 SPAN을 이루는 낱말을 원문 표기 그대로(대소문자·활용형 포함)
차례대로 담는다. 관사·전치사·조사처럼 따로 뜻을 설명할 값어치가 없는 기능어는
넣지 않고, 같은 낱말이 여러 번 나오면 한 번만 넣는다. SPAN이 낱말 하나뿐이면
그 하나만 담는다.

"dictionary_form" 은 "word"가 활용·굴절된 꼴(동사/형용사 어미 변화, 명사
곡용 등 — 언어를 가리지 않는다)일 때만 채운다. "form"에 그 사전형(기본형)을
원문 표기로 적고, "reading"에는 그 사전형을 읽는 법이 표기와 따로 있을 때만
채운다(예: 일본어 한자 표기 동사의 히라가나 읽기). 읽는 법이 따로 없거나
필요 없으면(영어 등) "reading"은 빈 문자열("")로 둔다. "meaning"에는 그
사전형의 뜻을 짧게 적는다. "word" 자체가 이미 사전형이거나 애초에 활용이
없는 낱말(명사·고유명사 등)이면 "dictionary_form" 전체를 null로 둔다.
- 예: "word"가 "食べた"(일본어, たべた) 라면 "dictionary_form"은
  {"form": "食べる", "reading": "たべる", "meaning": "먹다"}.

"hanja" 는 "word" 안에 한자(漢字/中文 등 CJK 표의문자)가 하나라도 포함되어
있을 때만 채운다 — 그 글자들을 등장 순서대로, ${hanjaFormat(lang)}. 한자가
하나도 없으면(가나·영문·한글 등만) 빈 리스트([])로 둔다.

"yomigana" 는 SPAN이 일본어일 때만, SPAN에 쓰인 모든 한자 단어의 표기와 히라가나
읽기를 담는다. 일본어가 아니면 빈 리스트([])로 둔다.`;
}

export function userPrompt(selected: string, context: string): string {
  return `CONTEXT:\n${context}\n\nSPAN:\n${selected}`;
}

/** The model's JSON, as ming_helper's _parse_json: code fences dropped, else the outer braces. */
export function parseJson(raw: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]+?)```/.exec(raw);
  const text = (fenced ? fenced[1] : raw).trim();
  try {
    return JSON.parse(text);
  } catch {
    const a = text.indexOf("{");
    const b = text.lastIndexOf("}");
    if (a === -1 || b <= a) throw new Error("응답에서 JSON을 찾지 못했습니다.");
    return JSON.parse(text.slice(a, b + 1));
  }
}

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const nullable = (value: unknown, same: string): string | null => {
  const text = str(value);
  return text && text !== same ? text : null;
};

/** The model's answer in a fixed shape, whatever it left out. */
export function normalize(data: unknown): Explanation {
  const object = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const list = (value: unknown) => (Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : []) as Record<string, unknown>[];
  const meaning = str(object.meaning);
  if (!meaning) throw new Error("응답에 meaning이 없습니다.");
  return {
    source_lang: str(object.source_lang),
    meaning,
    in_context: nullable(object.in_context, meaning),
    words: list(object.words)
      .map((word) => {
        const form = word.dictionary_form as Record<string, unknown> | null | undefined;
        const wordMeaning = str(word.meaning);
        return {
          word: str(word.word),
          meaning: wordMeaning,
          in_context: nullable(word.in_context, wordMeaning),
          dictionary_form:
            form && typeof form === "object" && str(form.form)
              ? { form: str(form.form), reading: str(form.reading), meaning: str(form.meaning) }
              : null,
          hanja: list(word.hanja)
            .map((h) => ({ char: str(h.char), gloss: str(h.gloss) }))
            .filter((h) => h.char),
        };
      })
      .filter((word) => word.word),
    yomigana: list(object.yomigana)
      .map((y) => ({ kanji: str(y.kanji), reading: str(y.reading) }))
      .filter((y) => y.kanji && y.reading),
  };
}

/** Pieces of `text` with readings over each yomigana word, for `<ruby>`. */
export function rubySegments(text: string, yomigana: Explanation["yomigana"]): { text: string; reading?: string }[] {
  const words = [...yomigana].sort((a, b) => b.kanji.length - a.kanji.length);
  const out: { text: string; reading?: string }[] = [];
  let plain = "";
  for (let i = 0; i < text.length; ) {
    const hit = words.find((y) => text.startsWith(y.kanji, i));
    if (hit) {
      if (plain) out.push({ text: plain });
      plain = "";
      out.push({ text: hit.kanji, reading: hit.reading });
      i += hit.kanji.length;
    } else plain += text[i++];
  }
  if (plain) out.push({ text: plain });
  return out;
}

/**
 * How the card lays out the words: a single word that is the passage itself goes up beside the
 * meaning; a few are listed open, many folded.
 */
export function wordsLayout(selected: string, words: Word[]): "inline" | "open" | "folded" | "none" {
  if (words.length === 0) return "none";
  if (words.length === 1 && words[0].word.trim() === selected.trim()) return "inline";
  return words.length <= 3 ? "open" : "folded";
}
