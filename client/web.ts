import type { PluginFilePanelProps } from "@getpaseo/plugin/client";
import type { EditorState, Transaction } from "@codemirror/state";
import type { EditorView, EditorViewConfig, Tooltip } from "@codemirror/view";
import { Platform } from "react-native";
import type { AskMode } from "../shared/explain";
import {
  COMMENT_CLOSE,
  COMMENT_OPEN,
  fromSuperscript,
  isKept,
  MARK_CLOSE,
  MARK_OPEN,
  type Mark,
  superscript,
  type TextRange,
} from "../shared/markdown";
import { findMatches } from "../shared/search";
import { nearestOccurrence } from "../shared/temp-notes";

// This plugin typechecks without the DOM library. Declare only what this module uses.
interface DomEvent {
  type: string;
  clientX: number;
  clientY: number;
  target?: unknown;
  key?: string;
  /** The physical key, such as "KeyY"; unlike `key`, the same under a Korean layout. */
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  preventDefault(): void;
  stopPropagation?(): void;
  stopImmediatePropagation?(): void;
}
type DomListener = (event: DomEvent) => void;
interface DomEvents {
  addEventListener(type: string, listener: DomListener, capture?: boolean): void;
  removeEventListener(type: string, listener: DomListener, capture?: boolean): void;
}
interface DomButton extends DomEvents {
  className: string;
  textContent: string | null;
  type: string;
  title: string;
}
interface DomDiv {
  className: string;
  appendChild(child: unknown): void;
}
interface DomRect {
  top: number;
  left: number;
  bottom: number;
  right: number;
}
interface DomElement extends DomEvents {
  contains(node: unknown): boolean;
  getBoundingClientRect(): DomRect;
}
interface DomText {
  nodeType: number;
  textContent: string | null;
  parentElement: { scrollIntoView(options: { block: string; behavior: string }): void } | null;
}
interface DomRange {
  startContainer: unknown;
  startOffset: number;
  commonAncestorContainer: unknown;
  toString(): string;
  getClientRects(): ArrayLike<DomRect>;
  getBoundingClientRect(): DomRect;
  selectNodeContents(node: unknown): void;
  setStart(node: unknown, offset: number): void;
  setEnd(node: unknown, offset: number): void;
  cloneRange(): DomRange;
}
interface DomSelection {
  rangeCount: number;
  isCollapsed: boolean;
  getRangeAt(index: number): DomRange;
}
declare const document: DomEvents & {
  createElement(tag: "button"): DomButton;
  createElement(tag: "div"): DomDiv;
  createRange(): DomRange;
  getSelection(): DomSelection | null;
  caretRangeFromPoint?(x: number, y: number): DomRange | null;
  elementFromPoint(x: number, y: number): DomElement | null;
  querySelectorAll(selector: string): Iterable<DomElement> & ArrayLike<DomElement>;
  createElement(tag: "style"): DomStyle;
  createTreeWalker(root: unknown, whatToShow: number): { nextNode(): DomText | null };
  head: { appendChild(child: unknown): void };
};
interface DomStyle {
  textContent: string | null;
  remove(): void;
}
declare const window: DomEvents;
declare function requestAnimationFrame(callback: () => void): number;
declare function cancelAnimationFrame(handle: number): void;
declare class MutationObserver {
  constructor(callback: () => void);
  observe(target: unknown, options: { childList?: boolean; subtree?: boolean; characterData?: boolean }): void;
  disconnect(): void;
}

const TEXT_NODE = 3;
const SHOW_TEXT = 4;
const SUPERSCRIPT_DIGIT = /[⁰¹²³⁴⁵⁶⁷⁸⁹]/;
const MARK_COLOR = "rgba(255, 212, 0, 0.38)";
/** A reader's instruction on an agent answer. */
const COMMENT_COLOR = "rgba(255, 92, 168, 0.28)";
const HOVER_SLACK = 3;

interface HighlightRegistry {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}
interface HighlightGlobals {
  CSS?: { highlights?: HighlightRegistry };
  Highlight?: new (...ranges: DomRange[]) => { priority: number };
}

/** A hovered footnote: its number and where to float its tooltip. */
export interface FootnoteHover {
  number: number;
  /** Position relative to the overlay's top-left corner: the left edge and just below the text. */
  left: number;
  top: number;
  /** Distance from the overlay's bottom edge to just above the text, for placing it above. */
  bottom: number;
  /** Overlay size, so the tooltip can stay inside it. */
  width: number;
  height: number;
}

export interface PreviewDecorations {
  /** Paints `marks` (in document order) as highlights; linked marks show their note on hover. */
  setMarks(marks: readonly Mark[]): void;
  /**
   * Scrolls footnote `number` into view, at its highlight or else its superscript, and flashes
   * it. Waits for a pending repaint. Reports whether it was found.
   */
  reveal(number: number): Promise<boolean>;
  /**
   * Footnote `number`'s painted passage as a selection, for opening the selection box on it: below
   * `point` (client coordinates) when given, else below the passage. Null when it is not painted.
   */
  selectionOf(number: number, point?: { x: number; y: number }): RenderedSelection | null;
  dispose(): void;
}

const FLASH_COLOR = "rgba(255, 170, 0, 0.75)";
const FLASH_MS = 1400;

/** A CSS highlight is set-like: decorations add and remove their own ranges. */
interface SharedHighlight {
  add(range: DomRange): unknown;
  delete(range: DomRange): boolean;
  priority: number;
}

/** The underline of an instruction already sent: still there, no longer waiting. */
const SENT_COMMENT_LINE = "rgb(232, 72, 150)";

const SHARED_HIGHLIGHTS = {
  "doc-ask-mark": `background-color: ${MARK_COLOR};`,
  "doc-ask-comment": `background-color: ${COMMENT_COLOR};`,
  "doc-ask-comment-sent": `text-decoration: underline dotted ${SENT_COMMENT_LINE}; text-decoration-thickness: 2px; text-underline-offset: 3px;`,
  "doc-ask-flash": `background-color: ${FLASH_COLOR};`,
} as const;
type SharedHighlightName = keyof typeof SHARED_HIGHLIGHTS;
const sharedHighlights = new Map<SharedHighlightName, SharedHighlight>();
let sharedHighlightStyle = false;

/**
 * One highlight per kind for every decorated view, so the page gets a single style element
 * however many messages or documents are on screen. Null without the Custom Highlight API.
 */
function sharedHighlight(name: SharedHighlightName): SharedHighlight | null {
  const globals = globalThis as HighlightGlobals;
  const registry = globals.CSS?.highlights;
  if (!registry || !globals.Highlight) return null;
  if (!sharedHighlightStyle) {
    const style = document.createElement("style");
    style.textContent = Object.entries(SHARED_HIGHLIGHTS)
      .map(([kind, declarations]) => `::highlight(${kind}) { ${declarations} }`)
      .join(" ");
    document.head.appendChild(style);
    sharedHighlightStyle = true;
  }
  let highlight = sharedHighlights.get(name);
  if (!highlight) {
    highlight = new globals.Highlight() as unknown as SharedHighlight;
    // A flash paints over the plain highlight.
    if (name === "doc-ask-flash") highlight.priority = 1;
    registry.set(name, highlight);
    sharedHighlights.set(name, highlight);
  }
  return highlight;
}

/**
 * Decorates rendered Markdown inside `container` without touching its DOM: paints highlights
 * through the CSS Custom Highlight API, and reports the footnote under the pointer, whether the
 * pointer is on a superscript reference or on a highlight linked to a footnote. Hover positions
 * are relative to `overlay`, the element the tooltip is drawn in. Without `superscripts`, only
 * highlights count: superscript digits in the text are not footnote references.
 */
export function decoratePreview(
  container: unknown,
  overlay: unknown,
  onHover: (hover: FootnoteHover | null) => void,
  onOpen: (number: number, point: { x: number; y: number }) => void,
  superscripts = true,
): PreviewDecorations {
  const none: PreviewDecorations = { setMarks() {}, reveal: async () => false, selectionOf: () => null, dispose() {} };
  if (Platform.OS !== "web" || !container || !overlay) return none;
  const root = container as DomElement;
  const overlayElement = overlay as DomElement;

  let marks: readonly Mark[] = [];
  let painted: LocatedMark[] = [];
  let frame = 0;

  const highlightOf = (mark: LocatedMark) =>
    sharedHighlight(mark.comment ? (mark.sent ? "doc-ask-comment-sent" : "doc-ask-comment") : "doc-ask-mark");
  const unpaint = () => {
    for (const mark of painted) highlightOf(mark)?.delete(mark.range);
    painted = [];
  };
  // Reveals wait for the next paint so they see the newest DOM.
  let afterPaint: (() => void)[] = [];
  const paint = () => {
    frame = 0;
    unpaint();
    painted = locateMarks(root, marks);
    for (const mark of painted) highlightOf(mark)?.add(mark.range);
    const waiting = afterPaint;
    afterPaint = [];
    for (const run of waiting) run();
  };

  let flashTimer: ReturnType<typeof setTimeout> | undefined;
  let flashed: DomRange | null = null;
  const unflash = () => {
    if (flashed) sharedHighlight("doc-ask-flash")?.delete(flashed);
    flashed = null;
  };
  const flash = (range: DomRange) => {
    unflash();
    sharedHighlight("doc-ask-flash")?.add(range);
    flashed = range;
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(unflash, FLASH_MS);
  };
  /** The footnote's highlight, or else its first superscript reference. */
  const rangeOf = (number: number): DomRange | null => {
    const mark = painted.find((m) => m.number === number);
    if (mark) return mark.range;
    if (!superscripts) return null;
    const target = superscript(number);
    const walker = document.createTreeWalker(root, SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      for (let i = text.indexOf(target); i !== -1; i = text.indexOf(target, i + 1)) {
        // The whole run must be this number, not part of a longer one.
        if (SUPERSCRIPT_DIGIT.test(text[i - 1] ?? "") || SUPERSCRIPT_DIGIT.test(text[i + target.length] ?? "")) continue;
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + target.length);
        return range;
      }
    }
    return null;
  };
  const revealNow = (number: number) => {
    const range = rangeOf(number);
    const element = (range?.startContainer as DomText | undefined)?.parentElement;
    if (!range || !element) return false;
    releaseChatFollow(element);
    element.scrollIntoView({ block: "center", behavior: "smooth" });
    flash(range);
    return true;
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  // The renderer may update the DOM after React commits; repaint whenever it changes. Watched
  // only while there is something to paint: most views have no highlights.
  let observer: MutationObserver | null = null;
  const observe = (needed: boolean) => {
    if (needed && !observer) {
      observer = new MutationObserver(schedule);
      observer.observe(root, { childList: true, subtree: true, characterData: true });
    } else if (!needed && observer) {
      observer.disconnect();
      observer = null;
    }
  };

  // Keyed by footnote only: moving between a highlight, its other lines and its superscript keeps
  // the tooltip where it first opened.
  let last: number | null = null;
  const report = (hover: FootnoteHover | null) => {
    const key = hover ? hover.number : null;
    if (key === last) return;
    last = key;
    onHover(hover);
  };
  const within = (rect: DomRect, x: number, y: number) =>
    x >= rect.left - HOVER_SLACK &&
    x <= rect.right + HOVER_SLACK &&
    y >= rect.top - HOVER_SLACK &&
    y <= rect.bottom + HOVER_SLACK;
  const hoverAt = (rect: DomRect, number: number): FootnoteHover => {
    const box = overlayElement.getBoundingClientRect();
    return {
      number,
      left: Math.max(0, rect.left - box.left - 12),
      top: rect.bottom - box.top + 4,
      bottom: box.bottom - rect.top + 4,
      width: box.right - box.left,
      height: box.bottom - box.top,
    };
  };

  /** The footnote under the point: a linked highlight with its reference, or a superscript. */
  /** The superscript number under the point, exactly; several numbers can follow one passage. */
  const superscriptAt = (x: number, y: number): { number: number; rect: DomRect } | null => {
    const caret = document.caretRangeFromPoint?.(x, y);
    const node = caret?.startContainer as DomText | undefined;
    if (!caret || !node || node.nodeType !== TEXT_NODE || !root.contains(node)) return null;
    const text = node.textContent ?? "";
    let start = caret.startOffset;
    if (!SUPERSCRIPT_DIGIT.test(text[start] ?? "")) start--;
    if (!SUPERSCRIPT_DIGIT.test(text[start] ?? "")) return null;
    let end = start + 1;
    while (start > 0 && SUPERSCRIPT_DIGIT.test(text[start - 1])) start--;
    while (end < text.length && SUPERSCRIPT_DIGIT.test(text[end])) end++;
    const run = document.createRange();
    run.setStart(node, start);
    run.setEnd(node, end);
    const rect = run.getBoundingClientRect();
    return within(rect, x, y) ? { number: fromSuperscript(text.slice(start, end)), rect } : null;
  };
  /** The footnote under the point: a superscript first, else a linked highlight. */
  const footnoteAt = (x: number, y: number): { number: number; rect: DomRect } | null => {
    const exact = superscripts ? superscriptAt(x, y) : null;
    if (exact) return exact;
    for (const mark of painted) {
      if (mark.number === null) continue;
      const rects = mark.hoverRange.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        if (within(rects[i], x, y) && !covered(mark.hoverRange, x, y)) return { number: mark.number, rect: rects[i] };
      }
    }
    return null;
  };
  /**
   * Whether something drawn over the text, such as the selection box, is what the point is on.
   * The highlight test is geometric, so it must ask the page what is actually on top there.
   */
  const covered = (range: DomRange, x: number, y: number): boolean => {
    const top = document.elementFromPoint(x, y);
    if (!top) return true;
    const text = range.commonAncestorContainer as DomElement;
    return !(top.contains(text) || text.contains?.(top));
  };

  const move: DomListener = (event) => {
    const hit = footnoteAt(event.clientX, event.clientY);
    report(hit ? hoverAt(hit.rect, hit.number) : null);
  };
  const leave: DomListener = () => report(null);
  // A plain click opens the footnote; a click that ends a drag selection does not.
  const click: DomListener = (event) => {
    if (document.getSelection()?.isCollapsed === false) return;
    const hit = footnoteAt(event.clientX, event.clientY);
    if (hit) onOpen(hit.number, { x: event.clientX, y: event.clientY });
  };
  root.addEventListener("mousemove", move);
  root.addEventListener("mouseleave", leave);
  root.addEventListener("click", click);

  return {
    setMarks(next) {
      // Nothing painted and nothing to paint: skip the work entirely.
      if (next.length === 0 && marks.length === 0 && painted.length === 0) return;
      marks = next;
      observe(next.length > 0);
      schedule();
    },
    reveal(number) {
      if (!frame) return Promise.resolve(revealNow(number));
      return new Promise((resolve) => afterPaint.push(() => resolve(revealNow(number))));
    },
    selectionOf(number, point) {
      const mark = painted.find((m) => m.number === number);
      if (!mark) return null;
      const rect = mark.range.getBoundingClientRect();
      const x = point?.x ?? rect.left;
      const y = point?.y ?? rect.bottom;
      const before = document.createRange();
      before.selectNodeContents(root);
      before.setEnd(mark.range.startContainer, mark.range.startOffset);
      const box = root.getBoundingClientRect();
      const maxLeft = Math.max(0, box.right - box.left - ACTIONS_WIDTH);
      return {
        text: mark.range.toString(),
        prefix: before.toString(),
        top: y + 12 - box.top,
        left: Math.min(maxLeft, Math.max(0, x - box.left - 8)),
        range: mark.range.cloneRange(),
      };
    },
    dispose() {
      observe(false);
      if (frame) cancelAnimationFrame(frame);
      root.removeEventListener("mousemove", move);
      root.removeEventListener("mouseleave", leave);
      root.removeEventListener("click", click);
      unpaint();
      unflash();
      if (flashTimer) clearTimeout(flashTimer);
      for (const run of afterPaint) run();
      afterPaint = [];
    },
  };
}

const SEARCH_COLOR = "rgba(64, 156, 255, 0.35)";
const SEARCH_CURRENT_COLOR = "rgba(255, 140, 0, 0.7)";

export interface PreviewSearch {
  /** Highlights every match of `query`, marks match `index` as current, and scrolls to it. */
  update(query: string, index: number): void;
  dispose(): void;
}

let searchCount = 0;

/**
 * Finds text in rendered Markdown inside `container` and paints the matches through the CSS
 * Custom Highlight API, leaving the DOM alone. Matches are found again whenever the rendering
 * changes; `onCount` hears the number of matches after every search.
 */
export function searchPreview(container: unknown, onCount: (count: number) => void): PreviewSearch {
  const none: PreviewSearch = { update() {}, dispose() {} };
  if (Platform.OS !== "web" || !container) return none;
  const root = container as DomElement;
  const globals = globalThis as HighlightGlobals;
  const registry = globals.CSS?.highlights;
  const Highlight = globals.Highlight;
  if (!registry || !Highlight) return none;
  const name = `doc-ask-search-${++searchCount}`;
  const currentName = `${name}-current`;
  const style = document.createElement("style");
  style.textContent =
    `::highlight(${name}) { background-color: ${SEARCH_COLOR}; } ` +
    `::highlight(${currentName}) { background-color: ${SEARCH_CURRENT_COLOR}; }`;
  document.head.appendChild(style);

  let query = "";
  let index = 0;
  let frame = 0;

  /** Ranges of every match, found in the text of all nodes joined so matches cross markup. */
  const locate = (): DomRange[] => {
    if (!query) return [];
    const nodes: DomText[] = [];
    const starts: number[] = [];
    let joined = "";
    const walker = document.createTreeWalker(root, SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      starts.push(joined.length);
      nodes.push(node);
      joined += node.textContent ?? "";
    }
    // The last node starting at or before `offset` (before it, for an end offset).
    const point = (offset: number, end: boolean) => {
      let low = 0;
      let high = nodes.length - 1;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (end ? starts[mid] < offset : starts[mid] <= offset) low = mid;
        else high = mid - 1;
      }
      return { node: nodes[low], offset: offset - starts[low] };
    };
    return findMatches(joined, query).map(({ from, to }) => {
      const start = point(from, false);
      const end = point(to, true);
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      return range;
    });
  };

  const paint = (reveal: boolean) => {
    frame = 0;
    const ranges = locate();
    const current = ranges.length === 0 ? -1 : Math.min(index, ranges.length - 1);
    const others = ranges.filter((_, i) => i !== current);
    if (others.length > 0) registry.set(name, new Highlight(...others));
    else registry.delete(name);
    if (current >= 0) {
      const highlight = new Highlight(ranges[current]);
      highlight.priority = 1;
      registry.set(currentName, highlight);
      if (reveal) {
        const element = (ranges[current].startContainer as DomText).parentElement;
        element?.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    } else {
      registry.delete(currentName);
    }
    onCount(ranges.length);
  };

  // The renderer may update the DOM after React commits; search again whenever it changes.
  const observer = new MutationObserver(() => {
    if (query && !frame) frame = requestAnimationFrame(() => paint(false));
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true });

  return {
    update(nextQuery, nextIndex) {
      query = nextQuery;
      index = nextIndex;
      if (frame) cancelAnimationFrame(frame);
      paint(true);
    },
    dispose() {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      registry.delete(name);
      registry.delete(currentName);
      style.remove();
    },
  };
}

/**
 * Calls `onFind` on Ctrl+F (⌘F on macOS) while `node` is the panel in use: the last pointer press
 * landed inside it, or, before any press, it is visible. The browser's own find is suppressed
 * then. Returns the cleanup.
 */
export function watchFindShortcut(node: unknown, onFind: () => void): () => void {
  if (Platform.OS !== "web" || !node) return () => {};
  const root = node as DomElement;
  let pressedInside: boolean | null = null;
  const visible = () => {
    const rect = root.getBoundingClientRect();
    return rect.right > rect.left && rect.bottom > rect.top;
  };
  const press: DomListener = (event) => {
    pressedInside = root.contains(event.target);
  };
  const key: DomListener = (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key?.toLowerCase() !== "f") return;
    if (!visible() || !(pressedInside ?? true)) return;
    event.preventDefault();
    event.stopImmediatePropagation?.();
    onFind();
  };
  document.addEventListener("pointerdown", press, true);
  window.addEventListener("keydown", key, true);
  return () => {
    document.removeEventListener("pointerdown", press, true);
    window.removeEventListener("keydown", key, true);
  };
}

/**
 * Alt+Y and Alt+N anywhere in the app, for answering a dialog: `onAnswer(true)` for Y. Matches the
 * physical key, so it also works while a Korean input method is on.
 */
export function watchYesNoKeys(onAnswer: (yes: boolean) => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const key: DomListener = (event) => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const yes = event.code === "KeyY" || event.key?.toLowerCase() === "y";
    const no = event.code === "KeyN" || event.key?.toLowerCase() === "n";
    if (!yes && !no) return;
    event.preventDefault();
    event.stopImmediatePropagation?.();
    onAnswer(yes);
  };
  window.addEventListener("keydown", key, true);
  return () => window.removeEventListener("keydown", key, true);
}

interface LocatedMark {
  /** The highlighted text, which is painted. */
  range: DomRange;
  /** The text plus its superscript reference: one hover target for the footnote. */
  hoverRange: DomRange;
  number: number | null;
  /** A reader's instruction, painted pink and followed by no reference. */
  comment: boolean;
  /** An instruction already sent, underlined instead of filled. */
  sent: boolean;
}

/** The node and offset just past the superscript reference that follows `offset` in `nodes[index]`. */
function pastReference(nodes: DomText[], index: number, offset: number): { node: DomText; offset: number } {
  let end = { node: nodes[index], offset };
  for (let i = index; i < nodes.length; i++) {
    const text = nodes[i].textContent ?? "";
    let pos = i === index ? offset : 0;
    while (pos < text.length && (SUPERSCRIPT_DIGIT.test(text[pos]) || text[pos] === ",")) pos++;
    if (pos > (i === index ? offset : 0)) end = { node: nodes[i], offset: pos };
    // Stop at the first character that is not part of the reference.
    if (pos < text.length) break;
  }
  return end;
}

interface DomPoint {
  node: DomText;
  offset: number;
  /** Index of `node` among the container's text nodes. */
  index: number;
}

/** A mark from `start` to `end`; its reference, unless it is an instruction, begins at `after`. */
function located(
  nodes: DomText[],
  start: DomPoint,
  end: DomPoint,
  after: DomPoint,
  mark: Mark,
): LocatedMark {
  const comment = mark.comment === true;
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const hoverRange = document.createRange();
  hoverRange.setStart(start.node, start.offset);
  const hoverEnd = mark.number === null || comment ? end : pastReference(nodes, after.index, after.offset);
  hoverRange.setEnd(hoverEnd.node, hoverEnd.offset);
  return { range, hoverRange, number: mark.number, comment, sent: comment && mark.sent === true };
}

/**
 * Finds each mark in the rendered DOM. The preview wraps marks in invisible sentinels, one pair
 * for footnotes and one for instructions, so each is found exactly where it is. If the renderer
 * dropped a kind's sentinels, falls back to a text search for each mark in order.
 */
function locateMarks(root: DomElement, marks: readonly Mark[]): LocatedMark[] {
  if (marks.length === 0) return [];
  const nodes: DomText[] = [];
  const sentinels = { [MARK_OPEN]: [], [MARK_CLOSE]: [], [COMMENT_OPEN]: [], [COMMENT_CLOSE]: [] } as Record<
    string,
    DomPoint[]
  >;
  let plain = "";
  const at: DomPoint[] = [];
  const walker = document.createTreeWalker(root, SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const index = nodes.push(node) - 1;
    const text = node.textContent ?? "";
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      // An opening sentinel starts the mark after itself; a closing one ends it before itself.
      if (ch === MARK_OPEN || ch === COMMENT_OPEN) sentinels[ch].push({ node, offset: i + 1, index });
      else if (ch === MARK_CLOSE || ch === COMMENT_CLOSE) sentinels[ch].push({ node, offset: i, index });
      if (!isKept(ch)) continue;
      plain += ch;
      at.push({ node, offset: i, index });
    }
  }

  const locateKind = (kind: Mark[], opens: DomPoint[], closes: DomPoint[]): LocatedMark[] => {
    if (opens.length === kind.length && closes.length === kind.length) {
      // The reference follows the close sentinel.
      return kind.map((mark, k) =>
        located(nodes, opens[k], closes[k], { ...closes[k], offset: closes[k].offset + 1 }, mark),
      );
    }
    const found: LocatedMark[] = [];
    let cursor = 0;
    for (const mark of kind) {
      const needle = [...mark.text].filter(isKept).join("");
      if (needle === "") continue;
      const chosen = plain.indexOf(needle, cursor);
      if (chosen === -1) continue;
      const last = at[chosen + needle.length - 1];
      const end = { ...last, offset: last.offset + 1 };
      found.push(located(nodes, at[chosen], end, end, mark));
      cursor = chosen + needle.length;
    }
    return found;
  };

  return [
    ...locateKind(
      marks.filter((mark) => !mark.comment),
      sentinels[MARK_OPEN],
      sentinels[MARK_CLOSE],
    ),
    ...locateKind(
      marks.filter((mark) => mark.comment),
      sentinels[COMMENT_OPEN],
      sentinels[COMMENT_CLOSE],
    ),
  ];
}

/** Text selected in rendered Markdown, with where to float the ask button. */
export interface RenderedSelection {
  text: string;
  /** Rendered text before the selection; `keptLength` turns it into a source-search hint. */
  prefix: string;
  /** Button position relative to the container's top-left corner. */
  top: number;
  left: number;
  /** A copy of the selected DOM range, for `holdHighlight` once focus leaves the text. */
  range: unknown;
}

const HELD_NAME = "doc-ask-held-selection";
const HELD_COLOR = "rgba(80, 140, 255, 0.35)";
let heldStyle: { remove(): void } | null = null;

/**
 * Keeps showing `range` as selected after the page selection moves elsewhere, such as into a
 * text field. Returns the cleanup.
 */
export function holdHighlight(range: unknown): () => void {
  const globals = globalThis as HighlightGlobals;
  const registry = globals.CSS?.highlights;
  if (Platform.OS !== "web" || !range || !registry || !globals.Highlight) return () => {};
  if (!heldStyle) {
    const style = document.createElement("style");
    style.textContent = `::highlight(${HELD_NAME}) { background-color: ${HELD_COLOR}; }`;
    document.head.appendChild(style);
    heldStyle = style;
  }
  registry.set(HELD_NAME, new globals.Highlight(range as DomRange));
  return () => registry.delete(HELD_NAME);
}

/** A 임시 각주 to paint: the passage and which repeat of it. */
export interface TempPassage {
  id: string;
  text: string;
  hint: number;
}

export interface TempPainter {
  set(passages: readonly TempPassage[]): void;
  dispose(): void;
}

/** Each passage's range in the rendered text under `root`, at the repeat nearest its hint. */
function passageRanges<P extends { text: string; hint: number }>(root: DomElement, passages: readonly P[]): (P & { range: DomRange })[] {
  let plain = "";
  const at: { node: DomText; offset: number }[] = [];
  const walker = document.createTreeWalker(root, SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? "";
    for (let i = 0; i < text.length; i++) {
      if (!isKept(text[i])) continue;
      plain += text[i];
      at.push({ node, offset: i });
    }
  }
  const found: (P & { range: DomRange })[] = [];
  for (const passage of passages) {
    const needle = [...passage.text].filter(isKept).join("");
    const start = nearestOccurrence(plain, needle, passage.hint);
    if (start === -1) continue;
    const first = at[start];
    const last = at[start + needle.length - 1];
    const range = document.createRange();
    range.setStart(first.node, first.offset);
    range.setEnd(last.node, last.offset + 1);
    found.push({ ...passage, range });
  }
  return found;
}

const PENDING_NAME = "doc-ask-pending";
/** A passage whose answer is being written: the footnote highlight, underlined while it waits. */
const PENDING_STYLE = `background-color: ${MARK_COLOR}; text-decoration: underline dashed rgb(214, 160, 0); text-decoration-thickness: 2px; text-underline-offset: 3px;`;
let pendingHighlight: SharedHighlight | null = null;

export interface PendingPainter {
  set(passages: readonly { text: string; hint: number }[]): void;
  dispose(): void;
}

/** Paints passages whose answer is still being written inside `container`, like a footnote highlight. */
export function paintPending(container: unknown): PendingPainter {
  const globals = globalThis as HighlightGlobals;
  const registry = globals.CSS?.highlights;
  if (Platform.OS !== "web" || !container || !registry || !globals.Highlight) return { set() {}, dispose() {} };
  if (!pendingHighlight) {
    const style = document.createElement("style");
    style.textContent = `::highlight(${PENDING_NAME}) { ${PENDING_STYLE} }`;
    document.head.appendChild(style);
    pendingHighlight = new globals.Highlight() as unknown as SharedHighlight;
    registry.set(PENDING_NAME, pendingHighlight);
  }
  const highlight = pendingHighlight;
  const root = container as DomElement;
  let passages: readonly { text: string; hint: number }[] = [];
  let painted: DomRange[] = [];
  let frame = 0;
  let observer: MutationObserver | null = null;
  const unpaint = () => {
    for (const range of painted) highlight.delete(range);
    painted = [];
  };
  const paint = () => {
    frame = 0;
    unpaint();
    painted = passageRanges(root, passages).map((p) => p.range);
    for (const range of painted) highlight.add(range);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  return {
    set(next) {
      if (next.length === 0 && passages.length === 0) return;
      passages = next;
      // The view may render again while the answer is written; repaint whenever it changes.
      if (next.length > 0 && !observer) {
        observer = new MutationObserver(schedule);
        observer.observe(root, { childList: true, subtree: true, characterData: true });
      } else if (next.length === 0 && observer) {
        observer.disconnect();
        observer = null;
      }
      schedule();
    },
    dispose() {
      observer?.disconnect();
      observer = null;
      if (frame) cancelAnimationFrame(frame);
      unpaint();
    },
  };
}

const TEMP_NAME = "doc-ask-temp-note";
let tempHighlight: SharedHighlight | null = null;

/**
 * Paints 임시 각주 inside `container` in the held-selection color and reports a plain click on
 * one with the same shape as a finished selection, so the selection box can reopen there.
 */
export function paintTempNotes(
  container: unknown,
  onOpen: (id: string, selection: RenderedSelection) => void,
): TempPainter {
  const globals = globalThis as HighlightGlobals;
  const registry = globals.CSS?.highlights;
  if (Platform.OS !== "web" || !container || !registry || !globals.Highlight) return { set() {}, dispose() {} };
  if (!tempHighlight) {
    const style = document.createElement("style");
    style.textContent = `::highlight(${TEMP_NAME}) { background-color: ${HELD_COLOR}; }`;
    document.head.appendChild(style);
    tempHighlight = new globals.Highlight() as unknown as SharedHighlight;
    registry.set(TEMP_NAME, tempHighlight);
  }
  const highlight = tempHighlight;
  const root = container as DomElement;
  let passages: readonly TempPassage[] = [];
  let painted: { id: string; range: DomRange }[] = [];
  let frame = 0;
  let observer: MutationObserver | null = null;

  const unpaint = () => {
    for (const p of painted) highlight.delete(p.range);
    painted = [];
  };
  const paint = () => {
    frame = 0;
    unpaint();
    if (passages.length === 0) return;
    painted = passageRanges(root, passages);
    for (const p of painted) highlight.add(p.range);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const observe = (needed: boolean) => {
    if (needed && !observer) {
      observer = new MutationObserver(schedule);
      observer.observe(root, { childList: true, subtree: true, characterData: true });
    } else if (!needed && observer) {
      observer.disconnect();
      observer = null;
    }
  };

  const click: DomListener = (event) => {
    if (document.getSelection()?.isCollapsed === false) return;
    const x = event.clientX;
    const y = event.clientY;
    for (const p of painted) {
      const rects = p.range.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
        const before = document.createRange();
        before.selectNodeContents(root);
        before.setEnd(p.range.startContainer, p.range.startOffset);
        const box = root.getBoundingClientRect();
        const maxLeft = Math.max(0, box.right - box.left - ACTIONS_WIDTH);
        onOpen(p.id, {
          text: p.range.toString(),
          prefix: before.toString(),
          top: y + 12 - box.top,
          left: Math.min(maxLeft, Math.max(0, x - box.left - 8)),
          range: p.range.cloneRange(),
        });
        return;
      }
    }
  };
  root.addEventListener("click", click);

  return {
    set(next) {
      if (next.length === 0 && passages.length === 0) return;
      passages = next;
      observe(next.length > 0);
      schedule();
    },
    dispose() {
      observe(false);
      if (frame) cancelAnimationFrame(frame);
      root.removeEventListener("click", click);
      unpaint();
    },
  };
}

/** Approximate width of the floating action buttons, to keep them inside the container. */
const ACTIONS_WIDTH = 120;

interface SelectionWatcher {
  root: DomElement;
  onChange: (selection: RenderedSelection | null) => void;
  /**
   * The selection last reported; an unchanged selection keeps its button position, so pressing
   * a button (which also fires mouseup) never moves the buttons out from under the pointer.
   */
  lastKey: string | null;
}

/** Every container watched for selections. One set of document listeners serves them all. */
const selectionWatchers = new Set<SelectionWatcher>();

function currentSelectionRange(): DomRange | null {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  return selection.getRangeAt(0);
}

function selectionOwner(range: DomRange | null): SelectionWatcher | undefined {
  if (!range) return undefined;
  for (const watcher of selectionWatchers) {
    if (watcher.root.contains(range.commonAncestorContainer)) return watcher;
  }
  return undefined;
}

function reportSelection(watcher: SelectionWatcher, selection: RenderedSelection | null): void {
  watcher.lastKey = selection ? `${selection.prefix.length}:${selection.text}` : null;
  watcher.onChange(selection);
}

/** After the mouse or a key is released: report to the container holding the selection. */
const settleSelection: DomListener = (event) => {
  const range = currentSelectionRange();
  const owner = selectionOwner(range);
  for (const watcher of selectionWatchers) if (watcher !== owner) reportSelection(watcher, null);
  if (!owner || !range) return;
  const root = owner.root;
  // Drop the invisible highlight sentinels the preview adds.
  const text = range.toString().split(MARK_OPEN).join("").split(MARK_CLOSE).join("");
  if (text.trim() === "") return reportSelection(owner, null);
  const before = document.createRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  const prefix = before.toString();
  if (`${prefix.length}:${text}` === owner.lastKey) return;
  const box = root.getBoundingClientRect();
  let x: number;
  let y: number;
  if (event.type === "mouseup") {
    // Where the drag ended.
    x = event.clientX;
    y = event.clientY + 12;
  } else {
    // Keyboard selection: the end of the selected text.
    const rects = range.getClientRects();
    const end = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
    x = end.right;
    y = end.bottom + 6;
  }
  const maxLeft = Math.max(0, box.right - box.left - ACTIONS_WIDTH);
  reportSelection(owner, {
    text,
    prefix,
    top: y - box.top,
    left: Math.min(maxLeft, Math.max(0, x - box.left - 8)),
    range: range.cloneRange(),
  });
};

/** While the selection changes: tell only containers with an open selection that it left. */
const collapseSelection = () => {
  const owner = selectionOwner(currentSelectionRange());
  for (const watcher of selectionWatchers) {
    if (watcher !== owner && watcher.lastKey !== null) reportSelection(watcher, null);
  }
};

/**
 * Reports selections inside `container` after the mouse or keyboard settles, and null when the
 * selection collapses or leaves it. A mouse selection places the buttons where the drag ended.
 * Returns the unsubscribe function.
 */
export function watchSelection(
  container: unknown,
  onChange: (selection: RenderedSelection | null) => void,
): () => void {
  if (Platform.OS !== "web" || !container) return () => {};
  const watcher: SelectionWatcher = { root: container as DomElement, onChange, lastKey: null };
  if (selectionWatchers.size === 0) {
    document.addEventListener("mouseup", settleSelection);
    document.addEventListener("keyup", settleSelection);
    document.addEventListener("selectionchange", collapseSelection);
  }
  selectionWatchers.add(watcher);
  return () => {
    selectionWatchers.delete(watcher);
    if (selectionWatchers.size === 0) {
      document.removeEventListener("mouseup", settleSelection);
      document.removeEventListener("keyup", settleSelection);
      document.removeEventListener("selectionchange", collapseSelection);
    }
  };
}

interface DomTextField {
  value: string;
  scrollHeight: number;
  setSelectionRange(start: number, end: number): void;
}

/**
 * On the web: puts the caret of text field `node` after its text, and returns how many lines of
 * `lineHeight` its text takes at its width, padding of `padding` (top and bottom together)
 * aside. Off the web, or without a field, 0 lines.
 */
export function caretToEnd(node: unknown, lineHeight: number, padding: number): number {
  if (Platform.OS !== "web" || !node) return 0;
  const field = node as DomTextField;
  if (typeof field.setSelectionRange !== "function") return 0;
  field.setSelectionRange(field.value.length, field.value.length);
  return field.value ? Math.round((field.scrollHeight - padding) / lineHeight) : 0;
}

/**
 * Stops presses on `node` from clearing the page selection. Presses in a text field inside go
 * through, so a click still places its caret. Returns the cleanup.
 */
export function keepSelectionOnPress(node: unknown): () => void {
  if (Platform.OS !== "web" || !node) return () => {};
  const element = node as DomElement;
  const prevent: DomListener = (event) => {
    const target = event.target as { closest?: (selector: string) => unknown } | null;
    if (target?.closest?.("textarea, input, [contenteditable='true']")) return;
    event.preventDefault();
  };
  element.addEventListener("mousedown", prevent);
  return () => element.removeEventListener("mousedown", prevent);
}

export interface DocViewerHandle {
  /** Replaces the shown text, touching only the changed range so the scroll position holds. */
  setText(text: string): void;
  /** Highlights every match of `query`, marks match `index` as current, and scrolls to it. */
  search(query: string, index: number): void;
  destroy(): void;
}

export type AskHandler = (range: TextRange, selected: string, mode: AskMode) => void;

/** The actions offered over a selection, in display order: label, icon and tooltip. */
export const ASK_ACTIONS: readonly { mode: AskMode; label: string; icon: string; tooltip: string }[] = [
  { mode: "term", label: "설명", icon: "Lightbulb", tooltip: "설명: 선택한 부분을 쉽게 설명" },
  { mode: "visual", label: "시각화", icon: "Shapes", tooltip: "시각화: 표, 다이어그램, 그림으로 설명" },
  { mode: "question", label: "질문", icon: "CircleHelp", tooltip: "질문: 선택한 부분에 대해 질문" },
];

/**
 * Read-only Markdown source view; a button appears over every non-empty selection. `onSearchCount`
 * hears the number of search matches after every search and every text change.
 */
export function mountViewer(
  parent: unknown,
  text: string,
  theme: PluginFilePanelProps["theme"],
  onAsk: AskHandler,
  onSearchCount: (count: number) => void,
): DocViewerHandle | null {
  if (Platform.OS !== "web" || !parent) return null;
  const { EditorState: State, StateEffect, StateField } =
    require("@codemirror/state") as typeof import("@codemirror/state");
  const { Decoration, EditorView: View, showTooltip } =
    require("@codemirror/view") as typeof import("@codemirror/view");
  const { markdown } =
    require("@codemirror/lang-markdown") as typeof import("@codemirror/lang-markdown");
  const { syntaxHighlighting, defaultHighlightStyle } =
    require("@codemirror/language") as typeof import("@codemirror/language");

  function askTooltips(state: EditorState): readonly Tooltip[] {
    const main = state.selection.main;
    if (main.empty) return [];
    const range = { from: main.from, to: main.to };
    const selected = state.sliceDoc(main.from, main.to);
    if (selected.trim() === "") return [];
    return [
      {
        pos: main.head,
        above: main.head <= main.anchor,
        strictSide: true,
        arrow: false,
        create() {
          const bar = document.createElement("div");
          bar.className = "cm-doc-ask-actions";
          for (const action of ASK_ACTIONS) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "cm-doc-ask-button";
            button.textContent = action.label;
            button.title = action.tooltip;
            // Keep the editor selection when the button is pressed.
            button.addEventListener("mousedown", (event) => event.preventDefault());
            button.addEventListener("click", () => onAsk(range, selected, action.mode));
            bar.appendChild(button);
          }
          return { dom: bar as never };
        },
      },
    ];
  }

  const askField = StateField.define<readonly Tooltip[]>({
    create: askTooltips,
    update: (value, tr: Transaction) =>
      tr.docChanged || tr.selection ? askTooltips(tr.state) : value,
    provide: (field) => showTooltip.computeN([field], (state) => state.field(field)),
  });

  interface SearchState {
    query: string;
    index: number;
    matches: TextRange[];
  }
  const setSearch = StateEffect.define<SearchState>();
  const matchMark = Decoration.mark({ class: "cm-doc-ask-match" });
  const currentMark = Decoration.mark({ class: "cm-doc-ask-match-current" });
  const searchField = StateField.define<SearchState>({
    create: () => ({ query: "", index: 0, matches: [] }),
    update(value, tr: Transaction) {
      for (const effect of tr.effects) if (effect.is(setSearch)) return effect.value;
      if (!tr.docChanged || !value.query) return value;
      return { ...value, matches: findMatches(tr.state.doc.toString(), value.query) };
    },
    provide: (field) =>
      View.decorations.from(field, ({ index, matches }) => {
        const current = Math.min(index, matches.length - 1);
        return Decoration.set(
          matches.map((match, i) => (i === current ? currentMark : matchMark).range(match.from, match.to)),
        );
      }),
  });

  const view: EditorView = new View({
    parent: parent as EditorViewConfig["parent"],
    state: State.create({
      doc: text,
      extensions: [
        markdown(),
        syntaxHighlighting(defaultHighlightStyle),
        State.readOnly.of(true),
        View.lineWrapping,
        askField,
        searchField,
        View.updateListener.of((update) => {
          if (update.docChanged && update.state.field(searchField).query) {
            onSearchCount(update.state.field(searchField).matches.length);
          }
        }),
        View.contentAttributes.of({ "aria-label": "문서 (읽기 전용)" }),
        View.theme({
          "&": {
            height: "100%",
            color: theme.colors.foreground,
            backgroundColor: theme.colors.surface0,
          },
          ".cm-scroller": { overflow: "auto" },
          ".cm-content": { padding: "16px", caretColor: theme.colors.foreground },
          ".cm-tooltip.cm-doc-ask-actions": {
            display: "flex",
            gap: "6px",
            backgroundColor: "transparent",
            border: "none",
          },
          ".cm-doc-ask-match": { backgroundColor: SEARCH_COLOR },
          ".cm-doc-ask-match-current": { backgroundColor: SEARCH_CURRENT_COLOR },
          ".cm-doc-ask-button": {
            backgroundColor: theme.colors.accent,
            color: theme.colors.accentForeground,
            border: "none",
            borderRadius: "6px",
            padding: "4px 10px",
            cursor: "pointer",
            font: "inherit",
          },
        }),
      ],
    }),
  });

  return {
    setText(next) {
      const current = view.state.doc.toString();
      if (current === next) return;
      let start = 0;
      const max = Math.min(current.length, next.length);
      while (start < max && current[start] === next[start]) start++;
      let end = 0;
      while (
        end < max - start &&
        current[current.length - 1 - end] === next[next.length - 1 - end]
      ) {
        end++;
      }
      view.dispatch({
        changes: {
          from: start,
          to: current.length - end,
          insert: next.slice(start, next.length - end),
        },
      });
    },
    search(query, index) {
      const matches = findMatches(view.state.doc.toString(), query);
      const current = matches[Math.min(index, matches.length - 1)];
      view.dispatch({
        effects: [
          setSearch.of({ query, index, matches }),
          ...(current ? [View.scrollIntoView(current.from, { y: "center" })] : []),
        ],
      });
      onSearchCount(matches.length);
    },
    destroy() {
      view.destroy();
    },
  };
}

/**
 * Calls `handler` on every click inside `node` before the clicked element handles it, so a
 * link's own navigation still runs afterwards. Returns the cleanup.
 */
export function onClickCapture(node: unknown, handler: () => void): () => void {
  if (Platform.OS !== "web" || !node) return () => {};
  const element = node as DomElement;
  const listener: DomListener = () => handler();
  element.addEventListener("click", listener, true);
  return () => element.removeEventListener("click", listener, true);
}

interface DomLinkNode {
  textContent: string | null;
  parentElement: DomLinkNode | null;
}
declare function getComputedStyle(element: unknown): { cursor: string };

/**
 * Takes clicks on links inside `node` that `actionFor` has an action for (by the link's text)
 * away from Paseo and runs the action instead. A link is an element under the pointer drawn
 * with a pointer cursor. Returns the cleanup; a no-op off the web.
 */
export function interceptSystemLinkClicks(
  node: unknown,
  actionFor: (text: string) => (() => void) | null,
): () => void {
  if (Platform.OS !== "web" || !node) return () => {};
  const element = node as DomElement;
  const listener: DomListener = (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const selection = document.getSelection();
    if (selection && !selection.isCollapsed) return;
    let current = event.target as DomLinkNode | null;
    while (current && current !== node) {
      if (getComputedStyle(current).cursor === "pointer") {
        // A footnote mark inside a link is drawn with a pointer too; its text is only part of the label.
        const action = actionFor((current.textContent ?? "").trim());
        if (action) {
          event.preventDefault();
          event.stopImmediatePropagation?.();
          event.stopPropagation?.();
          action();
          return;
        }
      }
      current = current.parentElement;
    }
  };
  element.addEventListener("click", listener, true);
  return () => element.removeEventListener("click", listener, true);
}

/**
 * Takes Enter for a dialog: calls `handler` before any focused control sees the key, so Enter
 * confirms instead of pressing whatever button holds focus. Returns the cleanup.
 */
export function onEnterKey(handler: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const listener: DomListener = (event) => {
    if (event.key !== "Enter" || event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    event.preventDefault();
    event.stopPropagation?.();
    handler();
  };
  document.addEventListener("keydown", listener, true);
  return () => document.removeEventListener("keydown", listener, true);
}

/** The rendered size of `node`, measured on demand instead of on every layout. */
export function elementSize(node: unknown): { width: number; height: number } {
  if (Platform.OS !== "web" || !node) return { width: 0, height: 0 };
  const box = (node as DomElement).getBoundingClientRect();
  return { width: box.right - box.left, height: box.bottom - box.top };
}

declare class IntersectionObserver {
  constructor(callback: (entries: { isIntersecting: boolean }[]) => void);
  observe(target: unknown): void;
  disconnect(): void;
}

/**
 * Calls `onChange` whenever `node` starts or stops being on screen. Paseo keeps inactive tabs
 * mounted and hidden, so this is how a panel or chat learns that its tab was opened. Returns
 * the cleanup.
 */
export function watchShown(node: unknown, onChange: (shown: boolean) => void): () => void {
  if (Platform.OS !== "web" || !node || typeof IntersectionObserver === "undefined") return () => {};
  let shown = false;
  const observer = new IntersectionObserver((entries) => {
    const next = entries[entries.length - 1]?.isIntersecting ?? shown;
    if (next === shown) return;
    shown = next;
    onChange(next);
  });
  observer.observe(node);
  return () => observer.disconnect();
}

/** The agent chat's scrolling viewport (host markup; Paseo 0.15.4). */
const CHAT_VIEWPORT = '[data-testid="agent-chat-scroll"]';

declare const WheelEvent: new (
  type: string,
  init: { deltaY: number; deltaMode: number; bubbles: boolean; cancelable: boolean },
) => unknown;

/**
 * Stops the agent chat holding its bottom, so a jump up the chat stays put. Paseo's chat list
 * keeps the newest output in view while scrolled to the bottom and scrolls back on every update
 * (a running agent's timer ticks each second), until the reader scrolls by hand; a script's
 * scroll does not count. A one-pixel wheel turn upward on the list counts as the reader's.
 * Checked against Paseo 0.17.4's chat list; a no-op outside the chat.
 */
function releaseChatFollow(element: unknown): void {
  const inside = element as { closest?: (selector: string) => unknown; dispatchEvent?: (event: unknown) => boolean };
  if (!inside.closest?.(CHAT_VIEWPORT)) return;
  inside.dispatchEvent?.(new WheelEvent("wheel", { deltaY: -1, deltaMode: 0, bubbles: true, cancelable: true }));
}

/**
 * Where `node` sits in the visible part of the chat around it: the distance from the viewport's
 * top to the node's top, and the viewport's height. Null outside a chat.
 */
export function chatViewport(node: unknown): { top: number; height: number } | null {
  if (Platform.OS !== "web" || !node) return null;
  const element = node as DomElement & { closest(selector: string): DomElement | null };
  const viewport = element.closest(CHAT_VIEWPORT);
  if (!viewport) return null;
  const box = viewport.getBoundingClientRect();
  return { top: element.getBoundingClientRect().top - box.top, height: box.bottom - box.top };
}

// ---------------------------------------------------------------------------
// Which agent a composer or question card belongs to
//
// Read from the app's own markup: the React props around the element, else the pane's selected
// agent tab. Checked against Paseo 0.15.4; a release that renames them breaks agentIdOf.

/** The selected agent tab of a pane, named `workspace-tab-agent_<agentId>`. */
const ACTIVE_AGENT_TAB = '[data-testid^="workspace-tab-agent_"][aria-selected="true"]';
const AGENT_TAB_PREFIX = "workspace-tab-agent_";
const PANE = '[data-testid^="workspace-pane-"]';
/** React's per-node fiber property; the composer sits inside components with an `agentId` prop. */
const REACT_FIBER_PREFIX = "__reactFiber$";
const FIBER_DEPTH = 120;

interface ComposerNode {
  closest(selector: string): ComposerNode | null;
  querySelector(selector: string): ComposerNode | null;
  getAttribute(name: string): string | null;
}

/** The agent whose composer holds `element`: its React props, else the pane's selected tab. */
function agentIdAround(element: ComposerNode): string | null {
  const key = Object.keys(element).find((name) => name.startsWith(REACT_FIBER_PREFIX));
  let fiber: unknown = key ? Reflect.get(element, key) : null;
  for (let depth = 0; depth < FIBER_DEPTH && fiber && typeof fiber === "object"; depth += 1) {
    const props: unknown = Reflect.get(fiber, "memoizedProps");
    if (props && typeof props === "object" && "agentId" in props) {
      const { agentId } = props as { agentId: unknown };
      if (typeof agentId === "string" && agentId) return agentId;
    }
    fiber = Reflect.get(fiber, "return");
  }
  const tab = element.closest(PANE)?.querySelector(ACTIVE_AGENT_TAB)?.getAttribute("data-testid");
  return tab?.startsWith(AGENT_TAB_PREFIX) ? tab.slice(AGENT_TAB_PREFIX.length) || null : null;
}

interface DomFrame {
  srcdoc: string;
  title: string;
  style: Record<string, string>;
  contentWindow: unknown;
  setAttribute(name: string, value: string): void;
  remove(): void;
}
interface MessageEventLike {
  source: unknown;
  data: unknown;
}

/** Smallest and largest height of a visual frame; taller content scrolls inside it. */
const FRAME_MIN_HEIGHT = 40;
const FRAME_MAX_HEIGHT = 560;

/** The page a visual aid runs in: theme colors as CSS variables, and a height report. */
function frameDocument(code: string, theme: PluginFilePanelProps["theme"]): string {
  const c = theme.colors;
  const style = `<style>
:root{--fg:${c.foreground};--muted:${c.foregroundMuted};--accent:${c.accent};--border:${c.border};--surface:${c.surface1};--bg:${c.surface0};color-scheme:light dark}
html,body{margin:0;padding:0;background:transparent;color:var(--fg);font:13px/1.5 system-ui,-apple-system,"Segoe UI","Malgun Gothic",sans-serif}
html{overflow:hidden}
svg{max-width:100%;height:auto;display:block;margin:0 auto}
canvas,img,video{max-width:100%}
</style>`;
  // Reports the content height to the panel, which sizes the frame to it. The page scrolls only
  // when taller than the frame can grow: a scrollbar narrows it, which would resize scaled
  // content such as an SVG, and so its height, again.
  const report = `<script>(function(){var last=0;function send(){var h=Math.ceil(document.documentElement.getBoundingClientRect().height);document.documentElement.style.overflowY=h>${FRAME_MAX_HEIGHT}?"auto":"hidden";if(h!==last){last=h;parent.postMessage({docAskFrameHeight:h},"*");}}
new ResizeObserver(send).observe(document.documentElement);addEventListener("load",send);send();})();</script>`;
  return `<!doctype html><html><head><meta charset="utf-8">${style}</head><body>${code}${report}</body></html>`;
}

/**
 * Draws a ```svg or ```html visual aid inside `parent` in a sandboxed frame: its scripts run,
 * but it cannot reach the app, its storage, or this page. The frame takes the height of its
 * content. Returns the cleanup; a no-op off the web.
 */
export function mountVisualFrame(
  parent: unknown,
  kind: "svg" | "html",
  code: string,
  theme: PluginFilePanelProps["theme"],
): () => void {
  if (Platform.OS !== "web" || !parent) return () => {};
  const doc = document as unknown as { createElement(tag: "iframe"): DomFrame };
  const frame = doc.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.title = kind === "svg" ? "그림" : "시각 자료";
  Object.assign(frame.style, {
    display: "block",
    width: "100%",
    height: `${kind === "svg" ? 160 : 240}px`,
    border: "0",
    background: "transparent",
  });
  (parent as DomDiv).appendChild(frame);
  // The page loads once the frame first comes on screen: a WebGL page started off screen may
  // never draw, and visuals far down a long note cost nothing until reached.
  let observer: IntersectionObserver | null = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer?.disconnect();
    observer = null;
    frame.srcdoc = frameDocument(code, theme);
  });
  observer.observe(frame);
  const onMessage = (event: unknown) => {
    const { source, data } = event as MessageEventLike;
    if (source !== frame.contentWindow) return;
    const height = (data as { docAskFrameHeight?: unknown } | null)?.docAskFrameHeight;
    if (typeof height !== "number" || !Number.isFinite(height)) return;
    frame.style.height = `${Math.min(FRAME_MAX_HEIGHT, Math.max(FRAME_MIN_HEIGHT, height))}px`;
  };
  window.addEventListener("message", onMessage as DomListener);
  return () => {
    window.removeEventListener("message", onMessage as DomListener);
    observer?.disconnect();
    frame.remove();
  };
}

interface DomTip {
  textContent: string | null;
  style: Record<string, string>;
  getBoundingClientRect(): DomRect;
  remove(): void;
}

/** The one tooltip bubble, drawn on the page body so no panel or row can clip or cover it. */
let tip: DomTip | null = null;

/**
 * Shows `label` in a bubble below `anchor`, lined up with its left or right edge and kept inside
 * the window. A no-op off the web.
 */
export function showTooltip(
  anchor: unknown,
  label: string,
  theme: PluginFilePanelProps["theme"],
  align: "left" | "right",
): void {
  if (Platform.OS !== "web" || !anchor) return;
  const doc = document as unknown as {
    createElement(tag: "div"): DomTip;
    body: { appendChild(child: unknown): void };
    documentElement: { clientWidth: number; clientHeight: number };
  };
  if (!tip) {
    tip = doc.createElement("div");
    doc.body.appendChild(tip);
  }
  const c = theme.colors;
  Object.assign(tip.style, {
    position: "fixed",
    zIndex: "2147483647",
    pointerEvents: "none",
    maxWidth: "260px",
    padding: "4px 8px",
    borderRadius: "6px",
    border: `1px solid ${c.border}`,
    background: c.surface2,
    color: c.foreground,
    font: '12px/16px system-ui,-apple-system,"Segoe UI","Malgun Gothic",sans-serif',
    boxShadow: "0 2px 8px rgba(0,0,0,0.18)",
    whiteSpace: "normal",
    left: "0px",
    top: "0px",
    visibility: "hidden",
    display: "block",
  });
  tip.textContent = label;
  const box = (anchor as DomElement).getBoundingClientRect();
  const own = tip.getBoundingClientRect();
  const width = own.right - own.left;
  const height = own.bottom - own.top;
  const view = doc.documentElement;
  let left = align === "right" ? box.right - width : box.left;
  left = Math.max(4, Math.min(left, view.clientWidth - width - 4));
  // Below the anchor, or above it when there is no room below.
  let top = box.bottom + 4;
  if (top + height > view.clientHeight - 4) top = box.top - height - 4;
  Object.assign(tip.style, { left: `${left}px`, top: `${Math.max(4, top)}px`, visibility: "visible" });
}

export function hideTooltip(): void {
  if (tip) tip.style.display = "none";
}

// ---------------------------------------------------------------------------
// Hovering attachment chips: in the composer, and in a sent user message
//
// WARNING: fragile by design. Paseo's attachment chips take no tooltip or press from plugins, so
// this reads the app's own markup, checked against Paseo 0.17.4: a composer chip by its test id
// and the attachment in the React props above it; a sent message's chip by its React key
// (`text:<index>`) and the `attachments` and `agentId` props of the message above it. A release
// that changes them only loses the chips' panel.

const ATTACHMENT_PILL = '[data-testid="composer-plugin-resource-attachment-pill"]';
/** How far up the React tree to look: Paseo wraps its views in many style layers. */
const ATTACHMENT_DEPTH = 120;
/** The React key Paseo gives a sent message's text attachment chip. */
const SENT_CHIP_KEY = /^text:(\d+)$/;

/** A plugin attachment as a chip shows it. */
export interface PillItem {
  id: string;
  text: string;
  url: string;
  resourceType: string;
}

/** A chip the pointer is on: its attachment and, for a sent message's chip, that message's agent. */
export interface ChipHit {
  item: PillItem;
  /** The agent a sent message went to; null for a chip still in the composer. */
  sentTo: string | null;
}

function fiberOf(element: unknown): unknown {
  const key = Object.keys(element as object).find((name) => name.startsWith(REACT_FIBER_PREFIX));
  return key ? Reflect.get(element as object, key) : null;
}

const field = (value: unknown, name: string): unknown =>
  value && typeof value === "object" ? Reflect.get(value, name) : undefined;

function asItem(value: unknown): PillItem | null {
  const id = field(value, "id");
  const text = field(value, "text");
  const url = field(value, "url");
  const resourceType = field(value, "resourceType");
  return typeof id === "string" && typeof text === "string" && typeof url === "string" && typeof resourceType === "string"
    ? { id, text, url, resourceType }
    : null;
}

/** The attachment of the composer chip `element`. */
function composerChip(element: unknown): PillItem | null {
  let fiber = fiberOf(element);
  for (let depth = 0; depth < ATTACHMENT_DEPTH && fiber && typeof fiber === "object"; depth += 1) {
    const item = field(field(field(fiber, "memoizedProps"), "attachment"), "item");
    if (item) return asItem(item);
    fiber = Reflect.get(fiber, "return");
  }
  return null;
}

/** A sent message's attachment as a chip item; null for others. */
function sentItem(attachment: unknown): PillItem | null {
  const resource = field(attachment, "externalResource");
  return asItem({
    id: field(resource, "id"),
    text: field(attachment, "text"),
    url: field(resource, "url"),
    resourceType: field(resource, "resourceType"),
  });
}

/**
 * The sent message chip `target` is in: its element, its attachment and the message's agent.
 * The chip is told by its React key, so only a pointer on the chip itself finds it: the message's
 * bubble around it, though its text may be the chip's alone, does not.
 */
function sentChip(target: unknown): { element: unknown; item: PillItem; agentId: string } | null {
  let fiber = fiberOf(target);
  let host: unknown = null;
  let keyed: { element: unknown; index: number } | null = null;
  let chip: { element: unknown; item: PillItem } | null = null;
  for (let depth = 0; depth < ATTACHMENT_DEPTH && fiber && typeof fiber === "object"; depth += 1) {
    if (!keyed && !chip) {
      // The outermost element below the keyed chip is the chip's box.
      if (typeof Reflect.get(fiber, "type") === "string") host = Reflect.get(fiber, "stateNode");
      const key = Reflect.get(fiber, "key");
      const match = typeof key === "string" ? SENT_CHIP_KEY.exec(key) : null;
      if (match && host) keyed = { element: host, index: Number(match[1]) };
    }
    const props = field(fiber, "memoizedProps");
    const attachments = field(props, "attachments");
    if (!chip && Array.isArray(attachments)) {
      const item = keyed ? sentItem(attachments[keyed.index]) : null;
      if (!item || !keyed) return null;
      chip = { element: keyed.element, item };
    }
    // The message names its agent; above it, so does the agent's view.
    const agentId = field(props, "agentId");
    if (chip && typeof agentId === "string" && agentId) return { ...chip, agentId };
    fiber = Reflect.get(fiber, "return");
  }
  return null;
}

interface MovableElement {
  parentElement: MovableElement | null;
  nextSibling: unknown;
  appendChild(child: unknown): void;
  insertBefore(child: unknown, before: unknown): void;
}

/** The keys React puts on the element it renders the app into. */
const REACT_ROOT_KEYS = ["__reactContainer$", "_reactRootContainer"];

/**
 * Moves `node` (a view React renders) to the end of the element React renders the app into, so
 * a fixed position is the window's: an ancestor with a transform, even a moving one, would
 * otherwise hold and clip it. Events still reach React there, since React listens on that
 * element. Returns the function that puts the node back, which must run before React removes
 * it. A no-op off the web, or when the app's root is not found.
 */
export function liftToReactRoot(node: unknown): () => void {
  if (Platform.OS !== "web" || !node) return () => {};
  const element = node as MovableElement;
  const home = element.parentElement;
  let root = home;
  while (root && !Object.keys(root).some((key) => REACT_ROOT_KEYS.some((prefix) => key.startsWith(prefix)))) {
    root = root.parentElement;
  }
  if (!home || !root || root === home) return () => {};
  root.appendChild(element);
  return () => home.appendChild(element);
}

/**
 * Calls `onRemove` with a composer chip's attachment when the reader presses that chip's remove
 * button (the small one beside it), before Paseo acts on the press. Returns the cleanup; a no-op
 * off the web.
 */
export function watchChipRemoval(onRemove: (item: PillItem) => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const onClick: DomListener = (event) => {
    type Node = { closest?: (selector: string) => Node | null; parentElement?: Node | null; contains?: (other: unknown) => boolean; querySelector?: (selector: string) => Node | null };
    const button = (event.target as Node | null)?.closest?.('[role="button"], button');
    if (!button || button.closest?.(ATTACHMENT_PILL)) return;
    // The remove button sits beside the chip, in the chip's wrapper.
    const pill = button.parentElement?.querySelector?.(ATTACHMENT_PILL);
    if (!pill || button.contains?.(pill)) return;
    const item = composerChip(pill);
    if (item) onRemove(item);
  };
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}

/** A chip the pointer came onto, and where it is in the window. */
export interface PillHover {
  /** New for each time the pointer comes onto a chip, so what opens for it starts fresh. */
  seq: number;
  chip: ChipHit;
  rect: { left: number; top: number; right: number; bottom: number };
}

/** The test id of the panel a chip opens; the pointer on it keeps it open. */
export const CHIP_PANEL_ID = "doc-ask-chip-panel";
/** How long the panel stays after the pointer left both the chip and the panel. */
const CHIP_PANEL_CLOSE_MS = 250;
let pillHoverSeq = 0;

/**
 * Calls `onChange` when the pointer comes onto a chip, in the composer or in a sent message, that
 * `accept`s, and with null once it has left that chip, the panel it opened (test id
 * `CHIP_PANEL_ID`) and the gap between them, or on a press elsewhere. Returns the cleanup; a no-op off the web.
 */
export function watchAttachmentHover(
  accept: (chip: ChipHit) => boolean,
  onChange: (hover: PillHover | null) => void,
): () => void {
  if (Platform.OS !== "web") return () => {};
  const panelSelector = `[data-testid="${CHIP_PANEL_ID}"]`;
  let shown: unknown = null;
  let shownRect: PillHover["rect"] | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  const cancelClose = () => {
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = undefined;
  };
  const close = () => {
    cancelClose();
    if (!shown) return;
    shown = null;
    shownRect = null;
    onChange(null);
  };
  /**
   * Whether the point is on the shown chip, on its panel, or in the gap between them, which the
   * pointer crosses on its way from the chip to the panel.
   */
  const onChipOrPanel = (x: number, y: number) => {
    const within = (box: PillHover["rect"]) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    const chip = shownRect;
    if (!chip) return false;
    if (within(chip)) return true;
    // The shown panel: a frozen tab keeps its own, hidden, with an empty box.
    const panel = Array.from(document.querySelectorAll(panelSelector), (element) => element.getBoundingClientRect()).find(
      (box) => box.right > box.left && box.bottom > box.top,
    );
    if (!panel) return false;
    const gap = {
      left: Math.min(chip.left, panel.left),
      right: Math.max(chip.right, panel.right),
      top: Math.min(chip.bottom, panel.bottom),
      bottom: Math.max(chip.top, panel.top),
    };
    return within(panel) || within(gap);
  };
  const hitAt = (target: unknown): { element: unknown; chip: ChipHit } | null => {
    const pill = (target as { closest?: (selector: string) => unknown } | null)?.closest?.(ATTACHMENT_PILL);
    if (pill) {
      const item = composerChip(pill);
      return item ? { element: pill, chip: { item, sentTo: null } } : null;
    }
    const sent = target ? sentChip(target) : null;
    return sent ? { element: sent.element, chip: { item: sent.item, sentTo: sent.agentId } } : null;
  };
  /** Opens the panel for `hit` unless it is open for it already. */
  const show = (hit: { element: unknown; chip: ChipHit }) => {
    cancelClose();
    if (hit.element === shown) return;
    shown = hit.element;
    const box = (hit.element as DomElement).getBoundingClientRect();
    shownRect = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    onChange({ seq: ++pillHoverSeq, chip: hit.chip, rect: shownRect });
  };
  // Coming onto a chip opens its panel; only the chip itself does, not the space around it.
  const onOver: DomListener = (event) => {
    const target = event.target as { closest?: (selector: string) => unknown } | null;
    if (target?.closest?.(panelSelector)) return cancelClose();
    const hit = hitAt(target);
    if (hit && accept(hit.chip)) show(hit);
  };
  // The panel closes a moment after the pointer left the chip, the panel and the gap between them.
  const onMove: DomListener = (event) => {
    if (!shown) return;
    if (onChipOrPanel(event.clientX, event.clientY)) cancelClose();
    else closeTimer ??= setTimeout(close, CHIP_PANEL_CLOSE_MS);
  };
  // A press on a chip opens its panel too, as on a touch screen; a press elsewhere closes it.
  const onDown: DomListener = (event) => {
    const target = event.target as { closest?: (selector: string) => unknown } | null;
    if (target?.closest?.(panelSelector)) return;
    const hit = hitAt(target);
    if (hit && accept(hit.chip)) return show(hit);
    close();
  };
  document.addEventListener("pointerover", onOver, true);
  document.addEventListener("pointermove", onMove, true);
  document.addEventListener("pointerdown", onDown, true);
  return () => {
    document.removeEventListener("pointerover", onOver, true);
    document.removeEventListener("pointermove", onMove, true);
    document.removeEventListener("pointerdown", onDown, true);
    cancelClose();
  };
}

// ---------------------------------------------------------------------------
// The agent's pending question card
//
// WARNING: fragile by design, like the composer hook above. The card that asks the reader to pick
// answers (a permission request of kind "question") is Paseo's own markup with no plugin API;
// these selectors were checked against Paseo 0.17.0-beta.1. A release that renames them only
// stops the card's selections from being noticed.

const QUESTION_CARD = '[data-testid="question-form-card"]';
/** Parts of the card that are controls, not the question: left out of its text. */
const QUESTION_CONTROLS =
  '[data-testid="question-form-question-nav"], [data-testid="question-form-dismiss"], [data-testid="question-form-primary-action"], textarea, input';

interface CardElement extends DomElement {
  closest(selector: string): CardElement | null;
  querySelector(selector: string): CardElement | null;
  isConnected: boolean;
}

/**
 * Follows the question card in the pane holding `anchor` (any element of the agent's tab), and
 * calls `onCard` with it whenever it appears, changes or goes; also when its text changes. Returns
 * the cleanup; a no-op off the web.
 */
export function watchQuestionCard(anchor: unknown, onCard: (card: unknown | null) => void): () => void {
  if (Platform.OS !== "web" || !anchor) return () => {};
  const pane = (anchor as CardElement).closest(PANE);
  if (!pane) return () => {};
  let frame = 0;
  const check = () => {
    frame = 0;
    onCard(pane.querySelector(QUESTION_CARD));
  };
  const observer = new MutationObserver(() => {
    if (!frame) frame = requestAnimationFrame(check);
  });
  observer.observe(pane, { childList: true, subtree: true, characterData: true });
  check();
  return () => {
    observer.disconnect();
    if (frame) cancelAnimationFrame(frame);
  };
}

/** The question card's text without its controls: one line per text node. */
export function questionCardText(card: unknown): string {
  if (Platform.OS !== "web" || !card) return "";
  const lines: string[] = [];
  const walker = document.createTreeWalker(card, SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement as unknown as CardElement | null;
    if (parent?.closest(QUESTION_CONTROLS)) continue;
    const text = (node.textContent ?? "").trim();
    if (text) lines.push(text);
  }
  return lines.join("\n");
}

/** The agent whose tab holds `element`, or null. */
export function agentIdOf(element: unknown): string | null {
  if (Platform.OS !== "web" || !element) return null;
  return agentIdAround(element as ComposerNode);
}

/** `element`'s box in the window, and the window's height. */
export function windowBox(element: unknown): { top: number; left: number; width: number; height: number; windowHeight: number } {
  if (Platform.OS !== "web" || !element) return { top: 0, left: 0, width: 0, height: 0, windowHeight: 0 };
  const box = (element as DomElement).getBoundingClientRect();
  const view = (document as unknown as { documentElement: { clientHeight: number } }).documentElement;
  return { top: box.top, left: box.left, width: box.right - box.left, height: box.bottom - box.top, windowHeight: view.clientHeight };
}

/** Calls `onMove` when anything scrolls or the window resizes, until the returned cleanup. */
export function onWindowMove(onMove: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const listener: DomListener = () => onMove();
  window.addEventListener("scroll", listener, true);
  window.addEventListener("resize", listener);
  return () => {
    window.removeEventListener("scroll", listener, true);
    window.removeEventListener("resize", listener);
  };
}
