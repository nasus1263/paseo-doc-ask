import type { TranslateInput, TranslateRequest, TranslateResponse } from "../translate/background";
import {
  AFFIX,
  clipContext,
  CONTEXT_MAX,
  isJapanese,
  locate,
  rubySegments,
  snapToWords,
  type TranslationRecord,
  type Word,
  wordAt,
  wordsLayout,
} from "../translate/logic";
import { iconButton, type Overlay } from "./overlay";
import { offsetAt, type PageText, rangeAt, readPageText } from "./page-text";

/**
 * 풀이 by the local LLM on the page: the 번역 button beside the 내용 입력 box, and 번역모드
 * (Alt+CapsLock, per tab), where a drag is snapped to words, except in Japanese, and explained
 * at once. Past 풀이 of the page are painted and show their card on hover.
 */

const TRANSLATED = "doc-ask-translated";
/** Elements whose click does something; a click on them is not a word to explain. */
const INTERACTIVE = "a[href], button, input, select, textarea, label, summary, details > summary, [role='button'], [role='link'], [role='tab'], [role='menuitem'], [onclick]";

const sheet = new CSSStyleSheet();
sheet.replaceSync(`::highlight(${TRANSLATED}) { background-color: rgba(84, 174, 255, 0.28); text-decoration: underline solid rgba(47, 111, 224, 0.8); text-decoration-thickness: 2px; text-underline-offset: 3px; }`);
document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];

function send<T>(request: TranslateRequest): Promise<T> {
  return chrome.runtime.sendMessage(request) as Promise<T>;
}

function editable(node: Node): boolean {
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return !!element?.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']");
}

/** The nearest element around `node` that is laid out as a block (a paragraph, cell, item…). */
function blockOf(node: Node): HTMLElement | null {
  let element = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  while (element && element !== document.body) {
    const display = getComputedStyle(element).display;
    if (display !== "contents" && !display.startsWith("inline")) return element;
    element = element.parentElement;
  }
  return null;
}

/**
 * The one element sent as context: the block holding the whole passage, or, when that is the
 * page itself or too long, the block where the passage starts.
 */
function contextOf(range: Range, selected: string): string {
  const whole = blockOf(range.commonAncestorContainer);
  const element = whole && whole.innerText.length <= CONTEXT_MAX ? whole : (blockOf(range.startContainer) ?? whole);
  return clipContext((element?.innerText ?? selected).trim() || selected, selected);
}

function lastRect(range: Range): DOMRect | null {
  const rects = range.getClientRects();
  return rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function formLine(word: Word): HTMLElement[] {
  const lines: HTMLElement[] = [];
  const form = word.dictionary_form;
  if (form) lines.push(el("div", "form", `사전형: ${form.form}${form.reading ? ` (${form.reading})` : ""}${form.meaning ? ` — ${form.meaning}` : ""}`));
  if (word.hanja.length) lines.push(el("div", "hanja", word.hanja.map((h) => `${h.char} ${h.gloss}`).join(" · ")));
  return lines;
}

export class Translator {
  modeOn = false;
  private records: TranslationRecord[] = [];
  private placed: { record: TranslationRecord; range: Range }[] = [];
  /** The card shown, and whether it stays until a click elsewhere (a fresh 풀이). */
  private shown: { key: TranslationRecord | "pending"; pinned: boolean } | null = null;
  private ticket = 0;
  private hideTimer: ReturnType<typeof setTimeout> | undefined;
  private repaint: ReturnType<typeof setTimeout> | undefined;
  private frame = 0;
  /** A right click during a 번역모드 drag: the drag ends without asking, and no menu opens. */
  private canceled = false;
  private suppressMenu = false;
  /**
   * A 번역모드 drag, which the extension draws itself so the selection snaps to words while it
   * grows: the page text when it started, where it started, and the text around that point.
   */
  private drag: { page: PageText; anchor: number; context: string; x: number; y: number; target: Element; moved: boolean } | null = null;
  private dragFrame = 0;

  constructor(
    private readonly overlay: Overlay,
    private readonly pageUrl: () => string,
    /** Whether a doc-ask footnote is at a point; a click there stays the footnote's. */
    private readonly footnoteAt: (x: number, y: number) => boolean,
  ) {
    document.addEventListener("keydown", (event) => this.onKey(event), true);
    document.addEventListener("mousedown", (event) => {
      if (this.modeOn && event.button === 2 && event.buttons & 1) {
        event.preventDefault();
        this.canceled = true;
        this.suppressMenu = true;
        this.drag = null;
        getSelection()?.removeAllRanges();
        return;
      }
      if (event.button === 0) {
        this.canceled = false;
        this.drag = null;
      }
      if (this.shown && !this.overlay.contains(event.target)) this.hide();
      if (event.button === 0 && this.modeOn) this.startDrag(event);
    }, true);
    document.addEventListener("mousemove", (event) => this.onDrag(event), true);
    document.addEventListener("contextmenu", (event) => {
      if (!this.suppressMenu) return;
      this.suppressMenu = false;
      event.preventDefault();
    }, true);
    document.addEventListener("mousemove", (event) => this.onMove(event), { passive: true });
    new MutationObserver((records) => {
      if (this.records.length === 0 || records.every((record) => this.overlay.host.contains(record.target))) return;
      clearTimeout(this.repaint);
      this.repaint = setTimeout(() => this.paint(), 400);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
    void this.load();
  }

  /** Reads this tab's mode and this page's past 풀이; again when the page's URL changes. */
  async load(): Promise<void> {
    try {
      const { on } = await send<{ on: boolean }>({ type: "tr.mode" });
      this.setMode(on);
      this.records = await send<TranslationRecord[]>({ type: "tr.list", url: this.pageUrl() });
    } catch (cause) {
      console.warn("[doc-ask] Could not load translations", cause);
      this.records = [];
    }
    this.hide();
    this.paint();
  }

  private setMode(on: boolean): void {
    this.modeOn = on;
    this.overlay.setMode(on);
  }

  private onKey(event: KeyboardEvent): void {
    if (event.code === "CapsLock" && event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      void send<{ on: boolean }>({ type: "tr.mode.toggle" }).then(({ on }) => this.setMode(on));
    } else if (event.key === "Escape" && this.shown) this.hide();
  }

  // --- painting ----------------------------------------------------------------------------

  private paint(): void {
    if (this.records.length === 0) {
      this.placed = [];
      CSS.highlights.delete(TRANSLATED);
      return;
    }
    const page = readPageText();
    this.placed = [];
    for (const record of this.records) {
      const at = locate(page.text, record);
      const range = at ? rangeAt(page, at.from, at.to) : null;
      if (range) this.placed.push({ record, range });
    }
    CSS.highlights.set(TRANSLATED, new Highlight(...this.placed.map(({ range }) => range)));
  }

  // --- asking ------------------------------------------------------------------------------

  /** The page text offset under a point, and the text node holding it. */
  private pointAt(page: PageText, x: number, y: number): { offset: number; node: Node } | null {
    const position = document.caretPositionFromPoint?.(x, y);
    const node = position?.offsetNode ?? null;
    if (!position || !node) return null;
    const offset = offsetAt(page, node, position.offset);
    return offset === null ? null : { offset, node };
  }

  /** Takes over a press on page text in 번역모드; Chrome's own selection would not snap. */
  private startDrag(event: MouseEvent): void {
    const target = event.target as Element | null;
    if (!target || this.overlay.contains(target) || editable(target)) return;
    // A press on an element's scrollbar stays the browser's.
    if (target instanceof HTMLElement && target.clientWidth > 0 && (event.offsetX > target.clientWidth || event.offsetY > target.clientHeight)) return;
    const page = readPageText();
    const point = this.pointAt(page, event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    getSelection()?.removeAllRanges();
    const block = blockOf(point.node);
    this.drag = {
      page,
      anchor: point.offset,
      context: clipContext(block?.innerText ?? "", ""),
      x: event.clientX,
      y: event.clientY,
      target,
      moved: false,
    };
  }

  /** Grows the drag's selection to the word under the pointer, or by character in Japanese. */
  private onDrag(event: MouseEvent): void {
    if (!this.drag) return;
    if (!(event.buttons & 1)) return;
    if (Math.abs(event.clientX - this.drag.x) + Math.abs(event.clientY - this.drag.y) >= 5) this.drag.moved = true;
    if (this.dragFrame) return;
    const { clientX: x, clientY: y } = event;
    this.dragFrame = requestAnimationFrame(() => {
      this.dragFrame = 0;
      const drag = this.drag;
      if (!drag) return;
      const point = this.pointAt(drag.page, x, y);
      if (!point) return;
      const from = Math.min(drag.anchor, point.offset);
      const to = Math.max(drag.anchor, point.offset);
      const selection = getSelection();
      if (!selection) return;
      const quote = drag.page.text.slice(from, to);
      const snapped = from === to || isJapanese(quote, drag.context) ? { from, to } : snapToWords(drag.page.text, from, to);
      const range = snapped.from < snapped.to ? rangeAt(drag.page, snapped.from, snapped.to) : null;
      if (!range) return selection.removeAllRanges();
      selection.removeAllRanges();
      selection.addRange(range);
    });
  }

  /** 번역모드: explains the selection just made, snapped to words unless it reads as Japanese. */
  fromSelection(): void {
    const drag = this.drag;
    this.drag = null;
    const selection = getSelection();
    if (this.canceled) {
      this.canceled = false;
      selection?.removeAllRanges();
      return;
    }
    if (drag && !drag.moved) return this.clickWord(drag);
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (editable(range.startContainer) || this.overlay.host.contains(range.commonAncestorContainer)) return;
    const page = readPageText();
    const from = offsetAt(page, range.startContainer, range.startOffset);
    const to = offsetAt(page, range.endContainer, range.endOffset);
    if (from === null || to === null || to <= from) return;
    const quote = page.text.slice(from, to);
    const snapped = isJapanese(quote, contextOf(range, quote)) ? { from, to } : snapToWords(page.text, from, to);
    const next = rangeAt(page, snapped.from, snapped.to);
    if (!next) return;
    selection.removeAllRanges();
    selection.addRange(next);
    this.translate(next, "mode");
  }

  /**
   * A click without a drag explains the word under it. Links, buttons and the like, and
   * footnotes, keep their own click.
   */
  private clickWord(drag: NonNullable<Translator["drag"]>): void {
    if (drag.target.closest(INTERACTIVE) || this.footnoteAt(drag.x, drag.y)) return;
    // A past 풀이 under the click shows as it is, even when it spans several words.
    const past = this.hitAt(drag.x, drag.y);
    if (past) return this.showRecord(past.record, past.range, true);
    const word = wordAt(drag.page.text, drag.anchor);
    const range = word ? rangeAt(drag.page, word.from, word.to) : null;
    const selection = getSelection();
    // The caret is the nearest text even on blank space: only a click on the word itself counts.
    const over = range && [...range.getClientRects()].some((r) => drag.x >= r.left && drag.x <= r.right && drag.y >= r.top && drag.y <= r.bottom);
    if (!range || !selection || !over) return;
    selection.removeAllRanges();
    selection.addRange(range);
    this.translate(range, "mode");
  }

  /** Explains `range` of the page; a stored 풀이 of the same passage is shown as is. */
  translate(range: Range, trigger: TranslationRecord["trigger"]): void {
    const page = readPageText();
    const from = offsetAt(page, range.startContainer, range.startOffset);
    const to = offsetAt(page, range.endContainer, range.endOffset);
    if (from === null || to === null || to <= from) return;
    const selected = page.text.slice(from, to);
    if (!selected.trim()) return;
    const input: TranslateInput = {
      url: this.pageUrl(),
      title: document.title,
      selected,
      context: contextOf(range, selected),
      from,
      to,
      prefix: page.text.slice(Math.max(0, from - AFFIX), from),
      suffix: page.text.slice(to, to + AFFIX),
      trigger,
    };
    this.ask(input, range);
  }

  private ask(input: TranslateInput, range: Range, redo?: number): void {
    const ticket = ++this.ticket;
    const anchor = () => lastRect(range);
    const rect = anchor();
    if (!rect) return;
    const loading = el("div");
    loading.append(el("span", "spin"), document.createTextNode(`풀이 중… ${input.selected.length > 40 ? `${input.selected.slice(0, 40)}…` : input.selected}`));
    this.show(rect, loading, "pending", true, anchor);
    void send<TranslateResponse>({ type: "tr.explain", input, ...(redo !== undefined ? { redo } : {}) })
      .catch((cause: unknown) => ({ error: cause instanceof Error ? cause.message : String(cause) }))
      .then((response) => {
        if (ticket !== this.ticket || this.pageUrl() !== input.url) return;
        if ("error" in response) {
          const box = el("div");
          const head = el("div", "head");
          head.append(el("div", "error", response.error));
          head.insertAdjacentHTML("beforeend", iconButton("redo", "다시"));
          head.lastElementChild!.addEventListener("click", () => this.ask(input, range, redo));
          box.append(head);
          this.show(rect, box, "pending", true, anchor);
          return;
        }
        const { record } = response;
        this.records = [...this.records.filter((r) => r.id !== record.id), record];
        this.paint();
        this.showRecord(record, range, true);
      });
  }

  // --- the card ----------------------------------------------------------------------------

  private show(rect: DOMRect, content: HTMLElement, key: TranslationRecord | "pending", pinned: boolean, anchor?: () => DOMRect | null): void {
    clearTimeout(this.hideTimer);
    this.shown = { key, pinned };
    this.overlay.showCard(rect, content, anchor);
  }

  private hide(): void {
    clearTimeout(this.hideTimer);
    if (!this.shown) return;
    this.shown = null;
    this.overlay.hideCard();
  }

  private showRecord(record: TranslationRecord, range: Range, pinned: boolean): void {
    const anchor = () => lastRect(range);
    const rect = anchor();
    if (rect) this.show(rect, this.render(record, range), record, pinned, anchor);
  }

  private render(record: TranslationRecord, range: Range): HTMLElement {
    const { result } = record;
    const root = el("div");
    const head = el("div", "head");
    const excerpt = el("div", "excerpt");
    const shownText = record.selected.length > 200 ? `${record.selected.slice(0, 200)}…` : record.selected;
    for (const part of rubySegments(shownText, result.yomigana)) {
      if (!part.reading) excerpt.append(part.text);
      else {
        const ruby = el("ruby", "", part.text);
        ruby.append(el("rt", "", part.reading));
        excerpt.append(ruby);
      }
    }
    head.append(excerpt);
    head.insertAdjacentHTML("beforeend", iconButton("copy", "번역 복사") + iconButton("redo", "다시 풀이") + iconButton("trash", "삭제"));
    const [copy, redo, remove] = [...head.querySelectorAll("button")];
    copy.addEventListener("click", () => void navigator.clipboard.writeText(result.meaning));
    redo.addEventListener("click", () => {
      const page = readPageText();
      const at = locate(page.text, record) ?? { from: record.from, to: record.to };
      const { id, sourceLang, targetLang, result: _, model, createdAt, ...input } = record;
      this.ask({ ...input, from: at.from, to: at.to }, range, id);
    });
    remove.addEventListener("click", () => {
      if (record.id !== undefined) void send({ type: "tr.delete", id: record.id });
      this.records = this.records.filter((r) => r !== record);
      this.paint();
      this.hide();
    });
    root.append(head);
    const meaning = el("div", "meaning", result.meaning);
    if (result.source_lang) meaning.append(el("span", "lang", result.source_lang));
    root.append(meaning);
    const layout = wordsLayout(record.selected, result.words);
    if (layout === "inline") root.append(...formLine(result.words[0]));
    if (result.in_context) root.append(el("div", "ctx", result.in_context));
    if (layout === "open" || layout === "folded") {
      const details = el("details");
      details.open = layout === "open";
      details.append(el("summary", "", `낱말 ${result.words.length}개`));
      for (const word of result.words) {
        const item = el("div", "word");
        item.append(el("b", "", word.word), ` ${word.meaning}`);
        if (word.in_context) item.append(el("div", "ctx", word.in_context));
        item.append(...formLine(word));
        details.append(item);
      }
      root.append(details);
    }
    return root;
  }

  private hitAt(x: number, y: number): { record: TranslationRecord; range: Range } | null {
    for (const entry of this.placed) {
      for (const rect of entry.range.getClientRects()) {
        if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return entry;
      }
    }
    return null;
  }

  /** Hovering a past 풀이 shows its card; leaving both closes it, unless it is pinned. */
  private onMove(event: MouseEvent): void {
    if (this.placed.length === 0 || this.frame) return;
    const { clientX: x, clientY: y } = event;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.shown?.pinned && (this.shown.key === "pending" || this.overlay.overCard(x, y))) return;
      const hit = this.hitAt(x, y);
      if (hit) {
        clearTimeout(this.hideTimer);
        if (this.shown?.key !== hit.record) this.showRecord(hit.record, hit.range, false);
      } else if (this.shown && !this.shown.pinned) {
        clearTimeout(this.hideTimer);
        if (this.overlay.overCard(x, y)) return;
        this.hideTimer = setTimeout(() => this.hide(), 200);
      }
    });
  }
}
