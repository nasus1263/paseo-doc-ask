import type { AskMode, PastedImage } from "../messages";
import { type Attached, pastedFiles, readPasted } from "../pasted-images";
import { attachTextareaKeys } from "../textarea-keys";
import { UI_HOST_ID } from "./page-text";

/**
 * The extension's UI on the page: the 내용 입력 box that opens on a selection, and the tooltip of
 * a footnote. Both live in a closed shadow root so the page's styles do not reach them.
 */

/** `excluded`: the note is held back from the next question on the page. `images`: pasted ones. */
export type BoxAction =
  | { kind: "ask"; mode: AskMode; text: string; images: PastedImage[] }
  | { kind: "comment"; text: string; excluded: boolean; images: PastedImage[] };

const ICONS = {
  send: '<path d="M22 2 11 13M22 2l-7 20-4-9-9-4z"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  term: '<path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/>',
  visual: '<rect x="3" y="3" width="7" height="7" rx="1"/><circle cx="17.5" cy="6.5" r="3.5"/><path d="M6.5 14 3 21h7z"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  question: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/>',
  comment: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  remove: '<path d="M18 6 6 18M6 6l12 12"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  redo: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/>',
  translate: '<path d="m5 8 6 6M4 14l6-6 2-3M2 5h12M7 2h1M22 22l-5-10-5 10M14 18h6"/>',
};

/** How long the delete button in a tooltip waits for its second press. */
const DELETE_ARM_MS = 3000;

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
.tip .head { display: flex; align-items: center; gap: 2px; margin: -4px -4px 4px 0; }
.tip .title { flex: 1; font-weight: 600; padding: 4px 0; }
.tip .head:hover .title { text-decoration: underline; }
.tip .body { white-space: pre-wrap; color: #57606a; }
.tip .more { color: #4c8bf5; font-size: 12px; margin-top: 4px; }
button.on { color: #2f6fe0; }
button.danger { color: #cf222e; }
.images { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.images:empty { display: none; }
.thumb { position: relative; width: 56px; height: 56px; border: 1px solid #d0d7de; border-radius: 6px; overflow: hidden; }
.thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.thumb button { position: absolute; top: 2px; right: 2px; width: 18px; height: 18px; border-radius: 9px;
  background: rgba(0,0,0,.6); color: #fff; }
.thumb button:hover { background: rgba(0,0,0,.8); color: #fff; }
.thumb svg { width: 12px; height: 12px; }
.trbtn { position: fixed; z-index: 2147483647; width: 24px; height: 24px; background: #fff; border: 1px solid #d0d7de;
  border-radius: 6px; box-shadow: 0 2px 8px rgba(0,0,0,.15); color: #2f6fe0; }
.trbtn svg { width: 15px; height: 15px; }
.card { position: fixed; z-index: 2147483647; width: 360px; max-height: 60vh; overflow: auto; box-sizing: border-box; padding: 8px 10px;
  font: 13px/1.5 system-ui, sans-serif; color: #1f2328; background: #fff; border: 1px solid #d0d7de; border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0,0,0,.18); }
.card .head { display: flex; align-items: flex-start; gap: 2px; margin: -4px -6px 4px 0; }
.card .excerpt { flex: 1; padding: 4px 0; color: #57606a; overflow-wrap: anywhere; }
.card ruby rt { font-size: .65em; color: #8c959f; }
.card .meaning { font-weight: 600; white-space: pre-wrap; }
.card .ctx { color: #57606a; white-space: pre-wrap; margin-top: 2px; }
.card .lang { color: #8c959f; font-size: 11px; font-weight: 400; margin-left: 4px; }
.card .form, .card .hanja { font-size: 12px; color: #57606a; margin-top: 2px; }
.card details { margin-top: 6px; border-top: 1px solid #d0d7de; padding-top: 4px; }
.card summary { cursor: pointer; color: #4c8bf5; font-size: 12px; }
.card .word { margin-top: 4px; }
.card .word b { font-weight: 600; }
.card .error { color: #cf222e; white-space: pre-wrap; }
.card .spin { width: 14px; height: 14px; border: 2px solid #d0d7de; border-top-color: #2f6fe0; border-radius: 50%;
  display: inline-block; vertical-align: -2px; margin-right: 6px; animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.mode { position: fixed; right: 12px; bottom: 12px; z-index: 2147483647; padding: 2px 8px; border-radius: 10px;
  font: 600 12px/1.6 system-ui, sans-serif; color: #fff; background: #2f6fe0; opacity: .85; pointer-events: none; }
@media (prefers-color-scheme: dark) {
  .trbtn { background: #1f2329; border-color: #3d444d; color: #7aa7ff; }
  .card { background: #1f2329; color: #e6edf3; border-color: #3d444d; }
  .card .excerpt, .card .ctx, .card .form, .card .hanja { color: #9198a1; }
  .card details { border-color: #3d444d; }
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
  /** Editing an existing 지시: its words and whether it is held back, to start with. */
  edit?: { text: string; excluded: boolean };
  /** The 번역 button just right of the selection's end, which asks the local LLM instead. */
  onTranslate?: () => void;
}

export class Overlay {
  readonly host: HTMLElement;
  private readonly root: ShadowRoot;
  private box: HTMLDivElement | null = null;
  private tip: HTMLDivElement | null = null;
  private boxOptions: BoxOptions | null = null;
  private trButton: HTMLButtonElement | null = null;
  private card: HTMLDivElement | null = null;
  private cardAnchor: DOMRect | null = null;
  private modeBadge: HTMLDivElement | null = null;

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
    const save = options.edit ? "지시 저장" : "지시";
    box.innerHTML = `<textarea rows="1" placeholder="내용 입력 · Enter 질문(비우면 설명) · Ctrl+Enter ${save} · 이미지 붙여넣기"></textarea>
      <div class="images"></div>
      <div class="row"><span class="status"></span>
        ${button("term", "설명 (빈 칸에서 Enter)")}${button("visual", "시각화")}${button("question", "질문 (Enter)")}${button("send", "")}${button("comment", `${save} (Ctrl+Enter)`)}
      </div><div class="grip" title="크기 조절"></div>`;
    this.root.append(box);
    this.box = box;
    if (options.onTranslate) {
      const onTranslate = options.onTranslate;
      const translate = document.createElement("button");
      translate.type = "button";
      translate.className = "trbtn";
      translate.title = "번역 (로컬 LLM 풀이)";
      translate.innerHTML = `<svg viewBox="0 0 24 24">${ICONS.translate}</svg>`;
      translate.addEventListener("mousedown", (event) => event.preventDefault());
      translate.addEventListener("click", () => onTranslate());
      this.root.append(translate);
      this.trButton = translate;
    }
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
    // Whether the 지시 written here goes out with the next question on the page.
    let excluded = options.edit?.excluded ?? false;
    if (options.edit) input.value = options.edit.text;
    const toggle = box.querySelector<HTMLButtonElement>('button[data-kind="send"]') as HTMLButtonElement;
    const showToggle = () => {
      toggle.innerHTML = `<svg viewBox="0 0 24 24">${excluded ? ICONS.ban : ICONS.send}</svg>`;
      toggle.title = excluded
        ? "다음 질문에서 제외: 이 지시는 해설 요청에 보내지 않는다. 누르면 포함"
        : "다음 질문에 포함: 이 지시를 이 페이지의 다음 해설 요청에 함께 보낸다. 누르면 제외";
      toggle.classList.toggle("on", !excluded);
    };
    showToggle();
    // Pasted images, shown under the text as thumbnails with a button that removes each.
    const strip = box.querySelector(".images") as HTMLDivElement;
    let attached: Attached[] = [];
    let reading = 0;
    const showImages = () => {
      strip.replaceChildren(
        ...attached.map((entry, index) => {
          const thumb = document.createElement("div");
          thumb.className = "thumb";
          const image = document.createElement("img");
          image.src = entry.url;
          image.alt = `첨부 이미지 ${index + 1}`;
          const remove = document.createElement("button");
          remove.type = "button";
          remove.title = "이미지 삭제";
          remove.innerHTML = `<svg viewBox="0 0 24 24">${ICONS.remove}</svg>`;
          remove.addEventListener("mousedown", (event) => event.preventDefault());
          remove.addEventListener("click", () => {
            attached = attached.filter((other) => other !== entry);
            showImages();
            input.focus();
          });
          thumb.append(image, remove);
          return thumb;
        }),
      );
      this.place();
    };
    input.addEventListener("paste", (event) => {
      const files = pastedFiles(event);
      if (files.length === 0) return;
      // The page must not take the image too.
      event.preventDefault();
      event.stopPropagation();
      status.textContent = "";
      for (const file of files) {
        // Images still being read count toward the limit too.
        const count = attached.length + reading;
        reading++;
        void readPasted(file, count).then((result) => {
          reading--;
          if (!this.box || this.box !== box) return;
          if (typeof result === "string") status.textContent = result;
          else {
            attached = [...attached, result];
            showImages();
          }
        });
      }
    });
    const images = () => attached.map((entry) => entry.image);
    const comment = () => void run({ kind: "comment", text: input.value.trim(), excluded, images: images() });
    const run = async (action: BoxAction) => {
      if (reading > 0) {
        status.textContent = "이미지를 읽는 중입니다. 잠시 후 다시 보내세요.";
        return;
      }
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
      void run({ kind: "ask", mode, text, images: images() });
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
    // An edited 지시 starts with its words, so the box fits them.
    resize();
    this.place();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  /** Closes the box; `notify` tells its owner, which forgets the selection. */
  closeBox(notify = true): void {
    if (!this.box) return;
    this.box.remove();
    this.box = null;
    this.trButton?.remove();
    this.trButton = null;
    const options = this.boxOptions;
    this.boxOptions = null;
    if (notify) options?.onClose();
  }

  private place(): void {
    this.placeCard();
    if (!this.box || !this.boxOptions) return;
    const rect = this.boxOptions.anchor();
    if (!rect) return;
    if (this.trButton) {
      this.trButton.style.left = `${Math.min(rect.right + 4, window.innerWidth - 32)}px`;
      this.trButton.style.top = `${rect.top + rect.height / 2 - 12}px`;
    }
    const { width, height } = this.box.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const below = rect.bottom + 6;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 6) : below;
    this.box.style.left = `${left}px`;
    this.box.style.top = `${top}px`;
  }

  /**
   * The title row opens the footnote in the side panel; the body opens the 내용 입력 box on its
   * passage (for a 지시, to edit it), as in the plugin. For a 지시 the title row ends with `next`,
   * when unsent, the toggle that holds it back from the next question or lets it go, and the
   * delete button, which calls `remove` on its second press.
   */
  showTip(
    rect: DOMRect,
    title: string,
    body: string,
    onClick: { title: () => void; body: () => void },
    instruction?: { next?: { excluded: boolean; toggle: () => void }; remove: () => void },
  ): void {
    this.hideTip();
    const tip = document.createElement("div");
    tip.className = "tip";
    const short = body.length > 400 ? `${body.slice(0, 400)}…` : body;
    const more = instruction ? "제목: 사이드패널에서 열기 · 본문: 고치기" : "제목: 사이드패널에서 열기 · 본문: 이 구절에 묻기";
    tip.innerHTML = `<div class="head" title="사이드패널에서 열기"><div class="title"></div></div><div class="body"></div><div class="more">${more}</div>`;
    const head = tip.querySelector(".head") as HTMLElement;
    (tip.querySelector(".title") as HTMLElement).textContent = title;
    (tip.querySelector(".body") as HTMLElement).textContent = short;
    if (instruction) {
      const { next, remove } = instruction;
      if (next) {
        head.insertAdjacentHTML(
          "beforeend",
          button(next.excluded ? "ban" : "send", next.excluded ? "다음 질문에 포함 (지금: 제외)" : "다음 질문에서 제외 (지금: 포함)"),
        );
        const toggle = head.lastElementChild as HTMLButtonElement;
        toggle.classList.toggle("on", !next.excluded);
        toggle.addEventListener("click", (event) => {
          event.stopPropagation();
          next.toggle();
        });
      }
      // Deleting takes a second press within a few seconds; only the icon turns red meanwhile.
      head.insertAdjacentHTML("beforeend", button("trash", "지시 삭제 (두 번 눌러 삭제)"));
      const trash = head.lastElementChild as HTMLButtonElement;
      let armed: ReturnType<typeof setTimeout> | undefined;
      const disarm = () => {
        armed = undefined;
        trash.classList.remove("danger");
        trash.title = "지시 삭제 (두 번 눌러 삭제)";
      };
      trash.addEventListener("click", (event) => {
        event.stopPropagation();
        if (armed === undefined) {
          trash.classList.add("danger");
          trash.title = "한 번 더 누르면 이 지시를 삭제";
          armed = setTimeout(disarm, DELETE_ARM_MS);
          return;
        }
        clearTimeout(armed);
        disarm();
        remove();
      });
    }
    tip.addEventListener("click", (event) => {
      if (head.contains(event.target as Node)) onClick.title();
      else onClick.body();
    });
    this.root.append(tip);
    this.tip = tip;
    const { width, height } = tip.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const top = rect.top - height - 6 >= 8 ? rect.top - height - 6 : rect.bottom + 6;
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  /**
   * The 풀이 card, next to `rect`; `content` is built by its owner. Replaces any card shown.
   * `anchor` keeps it beside its passage while the page scrolls.
   */
  showCard(rect: DOMRect, content: HTMLElement, anchor?: () => DOMRect | null): void {
    this.hideCard();
    const card = document.createElement("div");
    card.className = "card";
    card.append(content);
    this.root.append(card);
    this.card = card;
    this.cardAnchor = rect;
    this.cardAnchorOf = anchor ?? null;
    this.placeCard();
  }

  private cardAnchorOf: (() => DOMRect | null) | null = null;

  /** Puts the card above its passage, or below when there is no room. */
  placeCard(): void {
    if (!this.card) return;
    const rect = this.cardAnchorOf?.() ?? this.cardAnchor;
    if (!rect) return;
    this.cardAnchor = rect;
    const { width, height } = this.card.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const below = rect.bottom + 6;
    const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, rect.top - height - 6);
    this.card.style.left = `${left}px`;
    this.card.style.top = `${top}px`;
  }

  hideCard(): void {
    this.card?.remove();
    this.card = null;
    this.cardAnchorOf = null;
  }

  get cardOpen(): boolean {
    return this.card !== null;
  }

  overCard(x: number, y: number): boolean {
    if (!this.card) return false;
    const rect = this.card.getBoundingClientRect();
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }

  /** The corner mark of 번역모드. */
  setMode(on: boolean): void {
    if (on && !this.modeBadge) {
      const badge = document.createElement("div");
      badge.className = "mode";
      badge.textContent = "訳 번역모드";
      this.root.append(badge);
      this.modeBadge = badge;
    } else if (!on && this.modeBadge) {
      this.modeBadge.remove();
      this.modeBadge = null;
    }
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

/** An icon button's HTML, for UI built outside this class (the 풀이 card). */
export const iconButton = (kind: keyof typeof ICONS, title: string): string => button(kind, title);

function button(kind: keyof typeof ICONS, title: string): string {
  return `<button type="button" data-kind="${kind}" title="${title}"><svg viewBox="0 0 24 24">${ICONS[kind]}</svg></button>`;
}
