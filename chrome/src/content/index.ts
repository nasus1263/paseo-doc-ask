// Only pure helpers here: the content script runs on every page, so it stays small.
import { anchorRange, type Footnote, splitFollowUps, splitTitle } from "../../../shared/markdown";
import type { Asking, ContentEvent, ContentRequest, PageSelection } from "../messages";
import { Overlay } from "./overlay";
import { documentFor, elementsOf, offsetAt, type PageText, rangeAt, readPageText } from "./page-text";
import { Translator } from "./translate";

/**
 * Selecting text on a web page opens the 내용 입력 box; answers come back as footnotes painted on
 * the page. Painting uses the CSS Custom Highlight API, so the page's DOM is never changed.
 */

const NOTE = "doc-ask-note";
const COMMENT = "doc-ask-comment";
/** A 지시 already sent: underlined instead of filled, as in the plugin. */
const SENT = "doc-ask-comment-sent";
const PENDING = "doc-ask-pending";
const FLASH = "doc-ask-flash";
/** A passage asked about whose answer is still being written, as in the plugin. */
const ASKING = "doc-ask-asking";

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
::highlight(${NOTE}) { background-color: rgba(255, 213, 79, 0.55); }
::highlight(${COMMENT}) { background-color: rgba(255, 143, 199, 0.5); }
::highlight(${SENT}) { text-decoration: underline dotted rgba(236, 72, 153, 0.9); text-decoration-thickness: 2px; text-underline-offset: 3px; }
::highlight(${FLASH}) { background-color: rgba(255, 152, 0, 0.8); }
::highlight(${ASKING}) { background-color: rgba(255, 213, 79, 0.55); text-decoration: underline dashed rgb(214, 160, 0); text-decoration-thickness: 2px; text-underline-offset: 3px; }
`);
/** The passage the box asks about, painted as the page paints a selection. */
const pendingSheet = new CSSStyleSheet();
document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet, pendingSheet];

/** Chrome's own selection colours, for pages that do not style `::selection`. */
const SELECTION = { background: "rgb(51, 103, 209)", color: "rgb(255, 255, 255)" };

function paintPendingLikeSelection(range: Range): void {
  const container = range.startContainer;
  const element = container.nodeType === Node.ELEMENT_NODE ? (container as Element) : container.parentElement;
  const styled = element ? getComputedStyle(element, "::selection") : null;
  const own = styled && styled.backgroundColor !== "rgba(0, 0, 0, 0)" && styled.backgroundColor !== "transparent";
  const background = own ? styled.backgroundColor : SELECTION.background;
  const color = own ? styled.color : SELECTION.color;
  pendingSheet.replaceSync(`::highlight(${PENDING}) { background-color: ${background}; color: ${color}; }`);
  CSS.highlights.set(PENDING, new Highlight(range));
}

/** The page, without its #fragment (as `pageUrl` in shared/web.ts). */
function pageUrl(href: string): string {
  const hash = href.indexOf("#");
  return hash === -1 ? href : href.slice(0, hash);
}

const overlay = new Overlay();
let url = pageUrl(location.href);
const translator = new Translator(overlay, () => url, (x, y) => hitAt(x, y) !== null);
let notes: Footnote[] = [];
/** Passages of this page whose answers are being written. */
let asking: Asking[] = [];
/** Footnotes found on the page, with their ranges, for hover and click. */
let placed: { note: Footnote; range: Range }[] = [];

function send<T = unknown>(request: ContentRequest): Promise<T> {
  return chrome.runtime.sendMessage(request) as Promise<T>;
}

// --- footnotes ------------------------------------------------------------------------------

async function load(): Promise<void> {
  try {
    const response = await send<{ notes: Footnote[]; asking?: Asking[] }>({ type: "page.open", url });
    asking = response.asking ?? [];
    setNotes(response.notes);
  } catch (cause) {
    console.warn("[doc-ask] Could not load footnotes", cause);
  }
}

function setNotes(next: Footnote[]): void {
  notes = next;
  paint();
  // An open tooltip follows its note, as after toggling it for the next question.
  if (shown && shownRect) {
    const label = shown.label;
    const current = next.find((note) => note.label === label);
    if (current) showTip(current, shownRect);
    else {
      shown = null;
      overlay.hideTip();
    }
  }
}

/** Finds every footnote's passage in the current page and paints it. */
function paint(): void {
  const pageAsking = asking.filter((entry) => entry.label === undefined && entry.from !== undefined && entry.to !== undefined);
  if (notes.length === 0 && pageAsking.length === 0) {
    placed = [];
    CSS.highlights.delete(NOTE);
    CSS.highlights.delete(COMMENT);
    CSS.highlights.delete(SENT);
    CSS.highlights.delete(ASKING);
    return;
  }
  const page = readPageText();
  const askingRanges = pageAsking
    .map((entry) => rangeAt(page, entry.from!, entry.to!))
    .filter((range): range is Range => !!range);
  CSS.highlights.set(ASKING, new Highlight(...askingRanges));
  placed = [];
  for (const note of notes) {
    const anchor = note.meta.anchor;
    const at = anchor ? anchorRange(page.text, anchor) : null;
    const range = at ? rangeAt(page, at.from, at.to) : null;
    if (range) placed.push({ note, range });
  }
  CSS.highlights.set(NOTE, new Highlight(...placed.filter(({ note }) => !note.meta.comment).map(({ range }) => range)));
  const comments = placed.filter(({ note }) => note.meta.comment);
  CSS.highlights.set(COMMENT, new Highlight(...comments.filter(({ note }) => !note.meta.sent).map(({ range }) => range)));
  CSS.highlights.set(SENT, new Highlight(...comments.filter(({ note }) => note.meta.sent).map(({ range }) => range)));
}

// Pages change after load (SPAs, lazy content): paint again once they settle.
let repaint: ReturnType<typeof setTimeout> | undefined;
new MutationObserver((records) => {
  if ((notes.length === 0 && asking.length === 0) || records.every((record) => overlay.host.contains(record.target))) return;
  clearTimeout(repaint);
  repaint = setTimeout(paint, 400);
}).observe(document.body, { subtree: true, childList: true, characterData: true });

// --- selection ------------------------------------------------------------------------------

function editable(node: Node): boolean {
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return !!element?.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']");
}

/** The selection as a footnote request, or null when it holds no page text. */
function captureSelection(): { selection: PageSelection; range: Range } | null {
  const current = getSelection();
  if (!current || current.isCollapsed || current.rangeCount === 0) return null;
  return captureRange(current.getRangeAt(0).cloneRange(), current.toString().trim());
}

/** `range` of the page as a footnote request; `shown` is its text as the reader sees it. */
function captureRange(range: Range, shown = ""): { selection: PageSelection; range: Range } | null {
  if (editable(range.startContainer) || overlay.host.contains(range.commonAncestorContainer)) return null;
  const page: PageText = readPageText();
  const from = offsetAt(page, range.startContainer, range.startOffset);
  const to = offsetAt(page, range.endContainer, range.endOffset);
  if (from === null || to === null || to <= from) return null;
  const quote = page.text.slice(from, to);
  if (!quote.trim()) return null;
  const selected = shown || quote;
  return {
    range,
    selection: {
      url,
      title: document.title,
      pageText: page.text,
      from,
      to,
      selected,
      document: documentFor(selected, page.text.length > 0 ? from / page.text.length : 0),
      elements: elementsOf(range),
    },
  };
}

/** The passage the open box asks about, painted while the box has the focus. */
let pending: Range | null = null;
/** A press on the pending passage, which may become a native drag of its text. */
let pressOnPending = false;

function openBox(): void {
  const captured = captureSelection();
  if (captured) showBox(captured);
}

/** Opens the box on a passage; with `edit`, to rewrite that 지시 as in the plugin. */
function showBox({ selection, range }: { selection: PageSelection; range: Range }, edit?: Footnote): void {
  pending = range;
  paintPendingLikeSelection(range);
  overlay.openBox({
    anchor: () => {
      const rects = range.getClientRects();
      return rects.length > 0 ? rects[rects.length - 1] : null;
    },
    selectedText: selection.selected,
    ...(edit
      ? { edit: { text: commentOf(edit), excluded: edit.meta.excluded ?? false } }
      : {
          onTranslate: () => {
            overlay.closeBox();
            getSelection()?.removeAllRanges();
            translator.translate(range, "button");
          },
        }),
    onClose: () => {
      pending = null;
      CSS.highlights.delete(PENDING);
    },
    onAction: async (action) => {
      if (action.kind === "ask") {
        void send({
          type: "ask",
          selection,
          mode: action.mode,
          ...(action.text ? { question: action.text } : {}),
          ...(action.images.length ? { images: action.images } : {}),
        });
        overlay.closeBox();
        getSelection()?.removeAllRanges();
        return null;
      }
      const images = action.images.length ? { images: action.images } : {};
      const { error } = await send<{ error: string | null }>(
        edit
          ? { type: "comment.edit", url, label: edit.label, comment: action.text, excluded: action.excluded, ...images }
          : { type: "comment", selection, comment: action.text, excluded: action.excluded, ...images },
      );
      if (error) return error;
      overlay.closeBox();
      getSelection()?.removeAllRanges();
      return null;
    },
  });
}

document.addEventListener(
  "mousedown",
  (event) => {
    if (!overlay.boxOpen || overlay.contains(event.target)) return;
    // The page lost its selection to the box's input; a press on the passage selects it again,
    // so Chrome drags the text as usual instead of starting a new selection.
    if (event.button === 0 && pending && within(pending, event.clientX, event.clientY)) {
      const current = getSelection();
      current?.removeAllRanges();
      current?.addRange(pending);
      pressOnPending = true;
      return;
    }
    overlay.closeBox();
  },
  true,
);

// A drag of the passage keeps the box, so the text can even be dropped into it.
document.addEventListener("dragend", () => (pressOnPending = false), true);

document.addEventListener(
  "mouseup",
  (event) => {
    if (event.button !== 0 || overlay.contains(event.target)) return;
    // A click on the passage that did not become a drag: as a click outside the box.
    if (pressOnPending) {
      pressOnPending = false;
      overlay.closeBox();
      return;
    }
    // The selection settles after mouseup. In 번역모드 a drag is explained at once instead.
    setTimeout(() => (translator.modeOn ? translator.fromSelection() : openBox()), 0);
  },
  true,
);

// --- hover and click ------------------------------------------------------------------------

function within(range: Range, x: number, y: number): boolean {
  for (const rect of range.getClientRects()) {
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return true;
  }
  return false;
}

function hitAt(x: number, y: number): { note: Footnote; rect: DOMRect } | null {
  for (const { note, range } of placed) {
    for (const rect of range.getClientRects()) {
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return { note, rect };
    }
  }
  return null;
}

function describe(note: Footnote): { title: string; body: string } {
  const first = splitFollowUps(note.content)[0] ?? note.content;
  const titled = splitTitle(first);
  const memo = note.meta.memo ? `\n\n메모: ${note.meta.memo}` : "";
  return titled
    ? { title: `${titled.kind}: ${titled.subject}`, body: titled.body.trim() + memo }
    : { title: `각주 ${note.number}`, body: first + memo };
}

function openNote(note: Footnote): void {
  overlay.hideTip();
  void send({ type: "note.open", url, label: note.label });
}

/** A 지시's own words, without its title and follow-ups. */
function commentOf(note: Footnote): string {
  const first = splitFollowUps(note.content)[0] ?? "";
  return (splitTitle(first)?.body ?? first).trim();
}

/** Clicking a 지시 opens it for editing where it is; other footnotes open in the side panel. */
function clickNote(note: Footnote): void {
  overlay.hideTip();
  shown = null;
  const entry = note.meta.comment ? placed.find((p) => p.note.label === note.label) : undefined;
  const captured = entry ? captureRange(entry.range.cloneRange()) : null;
  if (!captured) return openNote(note);
  getSelection()?.removeAllRanges();
  showBox(captured, note);
}

/**
 * The body of a footnote's tooltip, as in the plugin: a 지시 opens for editing, another footnote
 * opens a fresh box on its passage. Falls back to the side panel when the passage is gone.
 */
function clickTipBody(note: Footnote): void {
  if (note.meta.comment) return clickNote(note);
  overlay.hideTip();
  shown = null;
  const entry = placed.find((p) => p.note.label === note.label);
  const captured = entry ? captureRange(entry.range.cloneRange()) : null;
  if (!captured) return openNote(note);
  getSelection()?.removeAllRanges();
  showBox(captured);
}

let shown: Footnote | null = null;
let hideTimer: ReturnType<typeof setTimeout> | undefined;
let shownRect: DOMRect | null = null;
let frame = 0;

/**
 * Shows `note`'s tooltip; a 지시 gets the delete button and, while unsent, the toggle for the
 * next question.
 */
function showTip(note: Footnote, rect: DOMRect): void {
  shown = note;
  shownRect = rect;
  const { title, body } = describe(note);
  const remove = () => {
    shown = null;
    overlay.hideTip();
    void send({ type: "note.delete", url, label: note.label });
  };
  const next = note.meta.sent
    ? undefined
    : { excluded: note.meta.excluded ?? false, toggle: () => void send({ type: "note.exclude", url, label: note.label }) };
  overlay.showTip(
    rect,
    title,
    body,
    { title: () => openNote(note), body: () => clickTipBody(note) },
    note.meta.comment ? { next, remove } : undefined,
  );
}

document.addEventListener(
  "mousemove",
  (event) => {
    if (placed.length === 0 || frame) return;
    const { clientX: x, clientY: y } = event;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const hit = hitAt(x, y);
      if (hit) {
        clearTimeout(hideTimer);
        if (hit.note !== shown) showTip(hit.note, hit.rect);
      } else if (shown) {
        // Crossing the gap to the tooltip starts the timer; reaching the tooltip stops it.
        clearTimeout(hideTimer);
        if (overlay.overTip(x, y)) return;
        hideTimer = setTimeout(() => {
          shown = null;
          overlay.hideTip();
        }, 200);
      }
    });
  },
  { passive: true },
);

document.addEventListener("click", (event) => {
  if (overlay.contains(event.target) || !getSelection()?.isCollapsed) return;
  const hit = hitAt(event.clientX, event.clientY);
  if (hit) clickNote(hit.note);
});

// --- background events ----------------------------------------------------------------------

function reveal(label: string): void {
  const entry = placed.find(({ note }) => note.label === label);
  if (!entry) return;
  const element = entry.range.startContainer.parentElement;
  element?.scrollIntoView({ block: "center", behavior: "smooth" });
  CSS.highlights.set(FLASH, new Highlight(entry.range));
  setTimeout(() => CSS.highlights.delete(FLASH), 1200);
}

chrome.runtime.onMessage.addListener((event: ContentEvent) => {
  if (event.type === "notes" && event.url === url) setNotes(event.notes);
  else if (event.type === "asking" && event.url === url) {
    asking = event.asking;
    paint();
  }
  else if (event.type === "reveal") reveal(event.label);
  else if (event.type === "url.changed") {
    const next = pageUrl(location.href);
    if (next === url) return;
    url = next;
    overlay.closeBox();
    asking = [];
    setNotes([]);
    void load();
    void translator.load();
  }
});

void load();
