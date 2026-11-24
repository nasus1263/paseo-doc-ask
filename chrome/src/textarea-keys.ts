import { deleteLine, type Edit, lineAt, pasteLineAbove } from "paseo-textarea/shared/edit";
import { editForKey } from "paseo-textarea/shared/keys";

/** Writes `next` into the textarea so the browser keeps undo history and the page sees an input event. */
function apply(el: HTMLTextAreaElement, next: Edit): void {
  const old = el.value;
  if (old !== next.value) {
    let p = 0;
    const max = Math.min(old.length, next.value.length);
    while (p < max && old[p] === next.value[p]) p++;
    let s = 0;
    while (s < max - p && old[old.length - 1 - s] === next.value[next.value.length - 1 - s]) s++;
    const inserted = next.value.slice(p, next.value.length - s);
    el.setSelectionRange(p, old.length - s);
    const done = inserted ? document.execCommand("insertText", false, inserted) : document.execCommand("delete", false);
    if (!done || el.value !== next.value) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(el, next.value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  el.setSelectionRange(next.start, next.end);
}

/**
 * Gives `el` paseo-textarea's editing keys: Shift+Enter list continuation, Tab indent, Ctrl+D,
 * Ctrl+L, Alt+Up/Down, bracket wrapping, `->` arrows, and line copy/cut with nothing selected.
 * Keys it does not handle (Enter, Ctrl+Enter, Esc, …) reach the field's own handlers.
 */
export function attachTextareaKeys(el: HTMLTextAreaElement): () => void {
  let lineClip: string | null = null;

  const keydown = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    const next = editForKey(
      el.value,
      el.selectionStart,
      el.selectionEnd,
      { key: event.key, ctrl: event.ctrlKey, shift: event.shiftKey, alt: event.altKey, meta: event.metaKey },
      false,
    );
    if (!next) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    apply(el, next);
  };

  const copyOrCut = (cut: boolean) => (event: ClipboardEvent) => {
    if (el.selectionStart !== el.selectionEnd || !event.clipboardData) {
      lineClip = null;
      return;
    }
    const clip = lineAt(el.value, el.selectionStart) + "\n";
    event.clipboardData.setData("text/plain", clip);
    event.preventDefault();
    lineClip = clip;
    if (cut) apply(el, deleteLine(el.value, el.selectionStart, el.selectionEnd));
  };

  // Pasting a line copied with nothing selected puts it above the cursor line.
  const paste = (event: ClipboardEvent) => {
    if (lineClip === null || el.selectionStart !== el.selectionEnd) return;
    if (event.clipboardData?.getData("text/plain") !== lineClip) return;
    event.preventDefault();
    apply(el, pasteLineAbove(el.value, el.selectionStart, lineClip));
  };

  const copy = copyOrCut(false);
  const cut = copyOrCut(true);
  el.addEventListener("keydown", keydown);
  el.addEventListener("copy", copy);
  el.addEventListener("cut", cut);
  el.addEventListener("paste", paste);
  return () => {
    el.removeEventListener("keydown", keydown);
    el.removeEventListener("copy", copy);
    el.removeEventListener("cut", cut);
    el.removeEventListener("paste", paste);
  };
}

/** A stable React callback ref that gives its textarea the editing keys while mounted. */
export const textareaKeysRef = (el: HTMLTextAreaElement | null) => (el ? attachTextareaKeys(el) : undefined);
