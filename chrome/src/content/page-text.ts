import type { ElementRef } from "../messages";

/**
 * The page's text as one string: every text node under <body> in document order, skipping
 * scripts, styles and the extension's own UI. Footnote anchors count occurrences in this string,
 * so it maps both ways between DOM positions and offsets.
 */
export interface PageText {
  text: string;
  nodes: Text[];
  /** Offset of each node's first character in `text`. */
  starts: number[];
}

const SKIPPED = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA"]);
/** The id of the extension's UI host, kept out of the page text. */
export const UI_HOST_ID = "paseo-doc-ask-host";

export function readPageText(root: Node = document.body): PageText {
  const nodes: Text[] = [];
  const starts: number[] = [];
  const parts: string[] = [];
  let length = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const element = node as Element;
        return SKIPPED.has(element.tagName) || element.id === UI_HOST_ID ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (text.data === "") continue;
    nodes.push(text);
    starts.push(length);
    parts.push(text.data);
    length += text.data.length;
  }
  return { text: parts.join(""), nodes, starts };
}

/** The offset in `page` of DOM position (`container`, `offset`), or null outside the page text. */
export function offsetAt(page: PageText, container: Node, offset: number): number | null {
  if (container.nodeType === Node.TEXT_NODE) {
    const index = page.nodes.indexOf(container as Text);
    if (index !== -1) return page.starts[index] + Math.min(offset, (container as Text).data.length);
  }
  // A position between nodes, or in a skipped one: the first page text node at or after it.
  const point = document.createRange();
  try {
    point.setStart(container, offset);
  } catch {
    return null;
  }
  let low = 0;
  let high = page.nodes.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (point.comparePoint(page.nodes[mid], 0) < 0) low = mid + 1;
    else high = mid;
  }
  return low < page.nodes.length ? page.starts[low] : page.text.length;
}

/** The node holding offset `at`: the last node starting at or before it. */
function nodeIndexAt(page: PageText, at: number): number {
  let low = 0;
  let high = page.nodes.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (page.starts[mid] <= at) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** A DOM range over `from`–`to` of the page text; null when the page has no text there. */
export function rangeAt(page: PageText, from: number, to: number): Range | null {
  if (page.nodes.length === 0 || from >= to || to > page.text.length) return null;
  const start = nodeIndexAt(page, from);
  // The end belongs to the node holding its last character.
  const end = nodeIndexAt(page, to - 1);
  const range = document.createRange();
  try {
    range.setStart(page.nodes[start], from - page.starts[start]);
    range.setEnd(page.nodes[end], to - page.starts[end]);
  } catch {
    return null;
  }
  return range;
}

/** Elements with an id a selection crosses: those inside it, then those around it. */
export function elementsOf(range: Range, limit = 100): ElementRef[] {
  const container = range.commonAncestorContainer;
  const root = container.nodeType === Node.ELEMENT_NODE ? (container as Element) : container.parentElement;
  if (!root) return [];
  const inside: ElementRef[] = [];
  for (const element of root.querySelectorAll("[id]")) {
    if (inside.length >= limit) break;
    if (element.id && element.id !== UI_HOST_ID && range.intersectsNode(element)) {
      inside.push({ id: element.id, tag: element.tagName.toLowerCase(), ancestor: false });
    }
  }
  const around: ElementRef[] = [];
  for (let element: Element | null = root; element && element !== document.documentElement; element = element.parentElement) {
    if (element.id) around.push({ id: element.id, tag: element.tagName.toLowerCase(), ancestor: true });
  }
  return [...inside, ...around];
}

/** Longest page text sent to the explainer, as the plugin's inline limit. */
const MAX_DOCUMENT = 120_000;

/**
 * The page text sent to the explainer: the page as rendered (line breaks between blocks), cut to
 * a window around the selection when it is too long.
 */
export function documentFor(selected: string, ratio: number): string {
  const text = document.body.innerText;
  if (text.length <= MAX_DOCUMENT) return text;
  const hint = Math.round(ratio * text.length);
  let at = -1;
  for (let i = text.indexOf(selected); i !== -1; i = text.indexOf(selected, i + 1)) {
    if (at === -1 || Math.abs(i - hint) < Math.abs(at - hint)) at = i;
  }
  const center = at === -1 ? hint : at;
  const from = Math.max(0, Math.min(center - MAX_DOCUMENT / 2, text.length - MAX_DOCUMENT));
  return `${from > 0 ? "…(앞부분 생략)\n" : ""}${text.slice(from, from + MAX_DOCUMENT)}${from + MAX_DOCUMENT < text.length ? "\n…(뒷부분 생략)" : ""}`;
}
