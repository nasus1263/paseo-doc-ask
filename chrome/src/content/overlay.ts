import type { AskMode } from "../messages";
import { attachTextareaKeys } from "../textarea-keys";
import { UI_HOST_ID } from "./page-text";

/**
 * The extension's UI on the page: the 내용 입력 box that opens on a selection, and the tooltip of
 * a footnote. Both live in a closed shadow root so the page's styles do not reach them.
 */

/** `excluded`: the note is held back from the next question on the page. */
export type BoxAction = { kind: "ask"; mode: AskMode; text: string } | { kind: "comment"; text: string; excluded: boolean };

const ICONS = {
  send: '<path d="M22 2 11 13M22 2l-7 20-4-9-9-4z"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  term: '<path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/>',
  visual: '<rect x="3" y="3" width="7" height="7" rx="1"/><circle cx="17.5" cy="6.5" r="3.5"/><path d="M6.5 14 3 21h7z"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  question: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/>',
  comment: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
};

const STYLE = `
:host { all: initial; }
.box, .tip { position: fixed; z-index: 2147483647; font: 13px/1.5 system-ui, sans-serif; color: #1f2328;
  background: #fff; border: 1px solid #d0d7de; border-radius: 8px; box-shadow: 0 8px 24px rgba(0,0,0,.18); }
.box { width: 340px; padding: 8px; box-sizing: border-box; display: flex; flex-direction: column; min-width: 260px; min-height: 86px; }
.box.sized textarea { flex: 1 1 0; max-height: none; }
.grip { position: absolute; right: 3px; bottom: 3px; width: 9px; height: 9px; cursor: nwse-resize; touch-action: none;
  border-right: 2px solid #8c959f; border-bottom: 2px solid #8c959f; border-bottom-right-radius: 3px; }
textarea { width: 100%; box-sizing: border-box; resize: none; border: 1px solid #d0d7de; border-radius: 6px;
  padding: 6px 8px; font: inherit; color: inherit; background: #fff; min-height: 34px; max-height: 140px; outline: none; }
textarea:focus { border-color: #4c8bf5; }
.row { display: flex; gap: 4px; margin-top: 6px; align-items: center; }
.row .status { flex: 1; color: #cf222e; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
button { all: unset; cursor: pointer; width: 28px; height: 28px; display: grid; place-items: center; border-radius: 6px; color: #57606a; }
button:hover { background: #eef1f4; color: #1f2328; }
svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.tip { max-width: 380px; max-height: 260px; overflow: hidden; padding: 8px 10px; pointer-events: auto; cursor: pointer; }
.tip .title { font-weight: 600; margin-bottom: 4px; }
.tip .body { white-space: pre-wrap; color: #57606a; }
.tip .more { color: #4c8bf5; font-size: 12px; margin-top: 4px; }
button.on { color: #2f6fe0; }
.tip .next { display: flex; align-items: center; gap: 4px; margin: -4px 0 4px -4px; color: #57606a; font-size: 12px; }
@media (prefers-color-scheme: dark) {
  .box, .tip { background: #1f2329; color: #e6edf3; border-color: #3d444d; }
  textarea { background: #0d1117; border-color: #3d444d; }
  button { color: #9198a1; } button:hover { background: #2d333b; color: #e6edf3; }
  .tip .body { color: #9198a1; }
}
`;

/** The size the reader gave the box, kept for the next one on this page. */
let boxSize: { width: number; height: number } | null = null;

interface BoxOptions {
  /** Where the selection ends on screen; the box opens below it, or above when it would overflow. */
  anchor: () => DOMRect | null;
  selectedText: string;
  onAction: (action: BoxAction) => Promise<string | null> | void;
  onClose: () => void;
}

export class Overlay {
  readonly host: HTMLElement;
  private readonly root: ShadowRoot;
  private box: HTMLDivElement | null = null;
  private tip: HTMLDivElement | null = null;
  private boxOptions: BoxOptions | null = null;

  constructor() {
    this.host = document.createElement("div");
    this.host.id = UI_HOST_ID;
    this.root = this.host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = STYLE;
    this.root.append(style);
    document.documentElement.append(this.host);
    window.addEventListener("scroll", () => this.place(), { passive: true, capture: true });
    window.addEventListener("resize", () => this.place(), { passive: true });
  }

  contains(target: EventTarget | null): boolean {
    return target === this.host;
  }

  get boxOpen(): boolean {
    return this.box !== null;
  }

  openBox(options: BoxOptions): void {
    this.closeBox(false);
    this.boxOptions = options;
    const box = document.createElement("div");
    box.className = "box";
    box.innerHTML = `<textarea rows="1" placeholder="내용 입력 · Enter 질문(비우면 설명) · Ctrl+Enter 주석"></textarea>
      <div class="row"><span class="status"></span>
        ${button("term", "설명 (빈 칸에서 Enter)")}${button("visual", "시각화")}${button("question", "질문 (Enter)")}${button("send", "")}${button("comment", "주석 (Ctrl+Enter)")}
      </div><div class="grip" title="크기 조절"></div>`;
    this.root.append(box);
    this.box = box;
    const input = box.querySelector("textarea") as HTMLTextAreaElement;
    attachTextareaKeys(input);
    const status = box.querySelector(".status") as HTMLSpanElement;
    const applySize = () => {
      if (!boxSize) return;
      box.classList.add("sized");
      box.style.width = `${boxSize.width}px`;
      box.style.height = `${boxSize.height}px`;
      input.style.height = "";
    };
    applySize();
    const resize = () => {
      // A box the reader sized keeps its size; the text scrolls inside it.
      if (boxSize) return;
      input.style.height = "auto";
      input.style.height = `${Math.min(input.scrollHeight + 2, 140)}px`;
      this.place();
    };
    // Whether the 주석 written here goes out with the next question on the page.
    let excluded = false;
    const toggle = box.querySelector<HTMLButtonElement>('button[data-kind="send"]') as HTMLButtonElement;
    const showToggle = () => {
      toggle.innerHTML = `<svg viewBox="0 0 24 24">${excluded ? ICONS.ban : ICONS.send}</svg>`;
      toggle.title = excluded
        ? "다음 질문에서 제외: 이 주석은 해설 요청에 보내지 않는다. 누르면 포함"
        : "다음 질문에 포함: 이 주석을 이 페이지의 다음 해설 요청에 함께 보낸다. 누르면 제외";
      toggle.classList.toggle("on", !excluded);
    };
    showToggle();
    const comment = () => void run({ kind: "comment", text: input.value.trim(), excluded });
    const run = async (action: BoxAction) => {
      status.textContent = "";
      const error = await options.onAction(action);
      if (error) status.textContent = error;
    };
    const ask = (mode: AskMode) => {
      const text = input.value.trim();
      if (mode === "question" && !text) {
        input.placeholder = "질문을 입력하세요";
        input.focus();
        return;
      }
      void run({ kind: "ask", mode, text });
    };
    input.addEventListener("input", resize);
    const grip = box.querySelector(".grip") as HTMLDivElement;
    grip.addEventListener("mousedown", (event) => event.preventDefault());
    grip.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      grip.setPointerCapture(event.pointerId);
      const rect = box.getBoundingClientRect();
      const start = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      const move = (next: PointerEvent) => {
        boxSize = {
          width: Math.max(260, Math.min(start.width + next.clientX - start.x, window.innerWidth - start.left - 8)),
          height: Math.max(86, Math.min(start.height + next.clientY - start.y, window.innerHeight - start.top - 8)),
        };
        applySize();
      };
      const end = () => {
        grip.removeEventListener("pointermove", move);
        input.focus();
      };
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", end, { once: true });
      grip.addEventListener("pointercancel", end, { once: true });
    });
    input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        this.closeBox();
      } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        comment();
      } else if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        ask(input.value.trim() ? "question" : "term");
      } else if (event.key.toLowerCase() === "c" && (event.ctrlKey || event.metaKey) && input.value === "") {
        event.preventDefault();
        void navigator.clipboard.writeText(options.selectedText).then(() => (status.textContent = ""));
      }
    });
    for (const element of box.querySelectorAll<HTMLButtonElement>("button")) {
      const kind = element.dataset.kind as AskMode | "comment" | "send";
      element.addEventListener("mousedown", (event) => event.preventDefault());
      element.addEventListener("click", () => {
        if (kind === "comment") comment();
        else if (kind === "send") {
          excluded = !excluded;
          showToggle();
        } else ask(kind);
      });
    }
    this.place();
    input.focus();
  }

  /** Closes the box; `notify` tells its owner, which forgets the selection. */
  closeBox(notify = true): void {
    if (!this.box) return;
    this.box.remove();
    this.box = null;
    const options = this.boxOptions;
    this.boxOptions = null;
    if (notify) options?.onClose();
  }

  private place(): void {
    if (!this.box || !this.boxOptions) return;
    const rect = this.boxOptions.anchor();
    if (!rect) return;
    const { width, height } = this.box.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const below = rect.bottom + 6;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 6) : below;
    this.box.style.left = `${left}px`;
    this.box.style.top = `${top}px`;
  }

  /**
   * `next`: for an unsent 주석, whether it goes out with the next question, and the toggle that
   * holds it back or lets it go.
   */
  showTip(
    rect: DOMRect,
    title: string,
    body: string,
    onClick: () => void,
    next?: { excluded: boolean; toggle: () => void },
  ): void {
    this.hideTip();
    const tip = document.createElement("div");
    tip.className = "tip";
    const short = body.length > 400 ? `${body.slice(0, 400)}…` : body;
    tip.innerHTML = `<div class="title"></div><div class="body"></div><div class="more">클릭하면 사이드패널에서 엽니다</div>`;
    (tip.querySelector(".title") as HTMLElement).textContent = title;
    (tip.querySelector(".body") as HTMLElement).textContent = short;
    if (next) {
      const row = document.createElement("div");
      row.className = "next";
      row.innerHTML = `${button(next.excluded ? "ban" : "send", next.excluded ? "다음 질문에 포함 (지금: 제외)" : "다음 질문에서 제외 (지금: 포함)")}<span>${next.excluded ? "다음 질문에서 제외" : "다음 질문에 포함"}</span>`;
      const toggle = row.querySelector("button") as HTMLButtonElement;
      toggle.classList.toggle("on", !next.excluded);
      toggle.addEventListener("click", (event) => {
        event.stopPropagation();
        next.toggle();
      });
      tip.prepend(row);
    }
    tip.addEventListener("click", onClick);
    this.root.append(tip);
    this.tip = tip;
    const { width, height } = tip.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const top = rect.top - height - 6 >= 8 ? rect.top - height - 6 : rect.bottom + 6;
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  hideTip(): void {
    this.tip?.remove();
    this.tip = null;
  }

  /** Whether the pointer is over the tooltip, which keeps it open. */
  overTip(x: number, y: number): boolean {
    if (!this.tip) return false;
    const rect = this.tip.getBoundingClientRect();
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }
}

function button(kind: keyof typeof ICONS, title: string): string {
  return `<button type="button" data-kind="${kind}" title="${title}"><svg viewBox="0 0 24 24">${ICONS[kind]}</svg></button>`;
}
