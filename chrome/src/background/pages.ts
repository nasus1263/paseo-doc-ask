import { annotateChat, chatNotes, markSent } from "../../../shared/chat";
import { type AskMode, explainRpc, explainStream, explainToEnd, explainWaitRpc } from "../../../shared/explain";
import {
  appendToFootnote,
  type Footnote,
  type NoteMeta,
  removeFootnote,
  replaceFootnoteBody,
  setNoteMeta,
  splitFollowUps,
  splitTitle,
} from "../../../shared/markdown";
import { imageSaveRpc } from "../../../shared/images";
import { webNotesReadRpc, webNotesWriteRpc } from "../../../shared/web";
import type { Asking, Message, PageSelection, PastedImage } from "../messages";
import { type Daemon, message as describe } from "./daemon";

/**
 * Footnotes on web pages, one controller per page. The same flow as the plugin's agent-message
 * footnotes (`client/chat-controller.tsx`): ask the workspace's explainer through `explainRpc`,
 * follow the answer through `explainStream`, then anchor it to the passage in the page's comment
 * file on the daemon. A page's whole text is one "message"; anchors count occurrences in it.
 */

/** The anchor key of a page's text; each page has its own file, so one key serves all. */
const PAGE_KEY = "page";
/** Above the plugin's 20-second wait per call, below the daemon's 30-second call limit. */
const EXPLAIN_CALL_TIMEOUT_MS = 35_000;

const MODE_LABEL: Record<AskMode, string> = { term: "설명", question: "질문", visual: "시각화" };

interface Host {
  daemon: Daemon;
  /** The workspace page `url`'s questions go to; may open the web workspace on first use. */
  workspaceFor(url: string): Promise<string | null>;
  /** Called on every change of a page's footnotes, message or passages being asked about. */
  changed(url: string, notesChanged: boolean, askingChanged: boolean): void;
  toast(text: string): void;
}

interface PageState {
  text: string | null;
  message: Message | null;
  asking: Asking[];
}

let askingCount = 0;

class PageNotes {
  state: PageState = { text: null, message: null, asking: [] };
  private loading: Promise<void> | null = null;
  private latestRequest = 0;
  private updating: Promise<unknown> = Promise.resolve();
  private parsed: { text: string; notes: Footnote[] } | null = null;

  constructor(
    readonly url: string,
    private readonly host: Host,
  ) {}

  /** Reads the page's footnotes once connected; later calls reuse the first read. */
  load(force = false): Promise<void> {
    if (this.loading && !force) return this.loading;
    this.loading = this.host.daemon
      .call<{ text: string }>(webNotesReadRpc, { url: this.url })
      .then(({ text }) => this.set({ text }))
      .catch((cause: unknown) => {
        this.loading = null;
        console.error("[doc-ask] Could not read page notes", cause);
      });
    return this.loading;
  }

  notes(): Footnote[] {
    const text = this.state.text ?? "";
    if (this.parsed?.text !== text) this.parsed = { text, notes: chatNotes(text) };
    return this.parsed.notes;
  }

  set(change: Partial<PageState>): void {
    const notesChanged = change.text !== undefined && change.text !== this.state.text;
    const askingChanged = change.asking !== undefined && change.asking !== this.state.asking;
    this.state = { ...this.state, ...change };
    this.host.changed(this.url, notesChanged, askingChanged);
  }

  /** Shows `passage` as being asked about until `work` settles, as the plugin does. */
  private async asking<T>(passage: Omit<Asking, "id">, work: () => Promise<T>): Promise<T> {
    const id = ++askingCount;
    this.set({ asking: [...this.state.asking, { ...passage, id }] });
    try {
      return await work();
    } finally {
      this.set({ asking: this.state.asking.filter((entry) => entry.id !== id) });
    }
  }

  openNote(label: string): void {
    const note = this.notes().find((n) => n.label === label);
    if (!note) return;
    const status = note.meta.comment ? "지시" : `각주 ${note.number}`;
    // The reader moved to another footnote: requests in flight no longer take the panel back,
    // they report by toast. A follow-up on this same footnote keeps it.
    const current = this.state.message;
    if (!(current?.kind === "pending" && current.note === label)) this.latestRequest++;
    this.set({ message: { kind: "note", title: "", status, answer: null, note: label } });
  }

  /** Closed by the reader: an answer arriving later does not reopen it. */
  closeMessage(): void {
    this.latestRequest++;
    this.set({ message: null });
  }

  private update(change: (text: string) => string | null, missing: string): Promise<string | null> {
    const run = this.updating.then(() => this.applyUpdate(change, missing));
    this.updating = run.catch(() => undefined);
    return run;
  }

  private async applyUpdate(change: (text: string) => string | null, missing: string): Promise<string | null> {
    const { text: latest } = await this.host.daemon.call<{ text: string }>(webNotesReadRpc, { url: this.url });
    const next = change(latest);
    if (next === null) return missing;
    const { status } = await this.host.daemon.call<{ status: "written" | "conflict" }>(webNotesWriteRpc, {
      url: this.url,
      text: next,
      base: latest,
    });
    if (status === "conflict") return "저장 실패: 그사이 각주가 변경되었습니다. 다시 시도해 주세요.";
    this.set({ text: next });
    return null;
  }

  /**
   * The reader's notes that go out with the next question, as the plugin's instructions go with
   * the next message: not sent yet and not held back.
   */
  private outgoingNotes(): { labels: string[]; readerNotes: { quote: string; comment: string; images?: string[] }[] } {
    const notes = this.notes().filter((n) => n.meta.comment && n.meta.anchor && !n.meta.sent && !n.meta.excluded);
    return {
      labels: notes.map((n) => n.label),
      // A note's images go out with it.
      readerNotes: notes.map((n) => ({
        quote: n.meta.anchor?.quote ?? "",
        comment: commentText(n),
        ...(n.meta.images?.length ? { images: n.meta.images } : {}),
      })),
    };
  }

  /** Stores pasted images on the daemon; their ids go with the request or the note. */
  private storeImages(images: PastedImage[] | undefined): Promise<string[]> {
    return Promise.all(
      (images ?? []).map((image) => this.host.daemon.call<{ id: string }>(imageSaveRpc, image).then(({ id }) => id)),
    );
  }

  /** Explains or answers a question about a selection on the page, adding a footnote. */
  async askPage(selection: PageSelection, mode: AskMode, question?: string, pasted?: PastedImage[]): Promise<void> {
    const label = MODE_LABEL[mode];
    const subject = mode === "question" && question ? question : selection.selected;
    const range = { from: selection.from, to: selection.to };
    const passage = { text: selection.selected, ...range };
    await this.asking(passage, () => this.run(`${label}: ${subject}`, undefined, async (workspaceId, requestId) => {
      const outgoing = this.outgoingNotes();
      const images = await this.storeImages(pasted);
      const { answer } = await this.explain({
        workspaceId,
        path: `web:${this.url}`,
        document: selection.document,
        selection: selection.selected,
        mode,
        question,
        requestId,
        elements: selection.elements,
        ...(outgoing.readerNotes.length ? { readerNotes: outgoing.readerNotes } : {}),
        ...(images.length ? { images } : {}),
      });
      let id = "";
      const failure = await this.update((latest) => {
        const result = annotateChat(latest, selection.pageText, PAGE_KEY, range, label, subject, answer);
        id = result.id;
        return markSent(result.comments, outgoing.labels);
      }, "");
      return { answer, failure, note: id };
    }));
  }

  /**
   * The reader's instruction (지시) on a passage; nothing goes to the AI now, it goes out with the
   * next question unless `excluded`. Returns an error, or null.
   */
  async addComment(
    selection: PageSelection,
    comment: string,
    excluded = false,
    pasted?: PastedImage[],
  ): Promise<string | null> {
    const range = { from: selection.from, to: selection.to };
    try {
      const images = await this.storeImages(pasted);
      return await this.update(
        (latest) =>
          annotateChat(latest, selection.pageText, PAGE_KEY, range, "지시", selection.selected, comment, {
            comment: true,
            excluded,
            images,
          }).comments,
        "",
      );
    } catch (cause) {
      return `저장 실패: ${describe(cause)}`;
    }
  }

  /**
   * Rewrites instruction `label`. An edited instruction counts as unsent again, so the new
   * wording goes out with the next question. Newly pasted images join those it has. Returns an
   * error, or null.
   */
  async editComment(label: string, comment: string, excluded: boolean, pasted?: PastedImage[]): Promise<string | null> {
    try {
      const images = await this.storeImages(pasted);
      return await this.update((latest) => {
        const meta = chatNotes(latest).find((n) => n.label === label)?.meta;
        const edited = meta ? replaceFootnoteBody(latest, label, comment) : null;
        if (!meta || edited === null) return null;
        return setNoteMeta(edited, label, { ...meta, sent: false, excluded, images: [...(meta.images ?? []), ...images] });
      }, "이 지시를 찾지 못했습니다.");
    } catch (cause) {
      return `저장 실패: ${describe(cause)}`;
    }
  }

  /** A follow-up on a footnote shown in the side panel; the answer joins that footnote. */
  async askNote(
    labelOfNote: string,
    selected: string,
    mode: AskMode,
    question?: string,
    whole = false,
    pasted?: PastedImage[],
  ): Promise<void> {
    const label = MODE_LABEL[mode];
    const subject = mode === "question" && question ? question : selected;
    const footnote = this.notes().find((n) => n.label === labelOfNote);
    const context = footnote?.content;
    // A follow-up on the whole footnote has no passage to paint.
    const passage = whole ? null : { text: selected, label: labelOfNote };
    const request = () => this.run(`${label}: ${subject}`, labelOfNote, async (workspaceId, requestId) => {
      const outgoing = this.outgoingNotes();
      const images = await this.storeImages(pasted);
      const { answer } = await this.explain({
        workspaceId,
        path: `web:${this.url}`,
        document: context ?? "",
        selection: selected,
        mode,
        question,
        context,
        passage: footnote?.passage,
        requestId,
        ...(outgoing.readerNotes.length ? { readerNotes: outgoing.readerNotes } : {}),
        ...(images.length ? { images } : {}),
      });
      const failure = await this.update((latest) => {
        const appended = appendToFootnote(latest, labelOfNote, label, subject, answer, whole ? undefined : selected);
        return appended === null ? null : markSent(appended, outgoing.labels);
      }, "저장 실패: 이 각주를 찾지 못했습니다.");
      return { answer, failure, note: labelOfNote };
    });
    await (passage ? this.asking(passage, request) : request());
  }

  /** Holds an unsent note back from the next question, or lets it go again. */
  async toggleExcluded(label: string): Promise<void> {
    await this.changeMeta(label, (meta) => ({ ...meta, excluded: !meta.excluded }));
  }

  /** Marks a note as sent, or as unsent again so it goes out with the next question. */
  async toggleSent(label: string): Promise<void> {
    await this.changeMeta(label, (meta) => ({ ...meta, sent: !meta.sent }));
  }

  private async changeMeta(label: string, change: (meta: NoteMeta) => NoteMeta): Promise<void> {
    let failure: string | null;
    try {
      failure = await this.update((latest) => {
        const meta = chatNotes(latest).find((n) => n.label === label)?.meta;
        return meta ? setNoteMeta(latest, label, change(meta)) : null;
      }, "이 지시를 찾지 못했습니다.");
    } catch (cause) {
      failure = `저장 실패: ${describe(cause)}`;
    }
    if (failure) this.set({ message: { kind: "failed", title: "", status: failure, answer: null, note: label } });
  }

  async removeNote(label: string): Promise<void> {
    let failure: string | null;
    try {
      failure = await this.update((latest) => {
        const removed = removeFootnote("", latest, label);
        return removed.found ? removed.comments : null;
      }, "이 각주를 찾지 못했습니다.");
    } catch (cause) {
      failure = `삭제 실패: ${describe(cause)}`;
    }
    if (failure) this.set({ message: { kind: "failed", title: "", status: failure, answer: null } });
    else if (this.state.message?.note === label) this.set({ message: null });
  }

  /** Asks the explainer, following the request over as many calls as the answer takes. */
  private explain(input: Record<string, unknown> & { requestId: string }): Promise<{ answer: string }> {
    const call =
      (rpc: typeof explainRpc | typeof explainWaitRpc) =>
      (body: unknown): Promise<{ answer: string | null }> =>
        this.host.daemon.call(rpc, body, EXPLAIN_CALL_TIMEOUT_MS);
    return explainToEnd(call(explainRpc), call(explainWaitRpc), input);
  }

  private async run(
    title: string,
    note: string | undefined,
    work: (
      workspaceId: string,
      requestId: string,
    ) => Promise<{ answer: string; failure: string | null; note: string }>,
  ): Promise<void> {
    const request = ++this.latestRequest;
    const report = (message: Message) => {
      if (this.latestRequest === request) this.set({ message });
      else this.host.toast(`${shortTitle(title)} — ${message.status}`);
    };
    let workspaceId: string | null;
    try {
      workspaceId = await this.host.workspaceFor(this.url);
    } catch (cause) {
      report({ kind: "failed", title, status: `워크스페이스를 열지 못했습니다: ${describe(cause)}`, answer: null, note });
      return;
    }
    if (!workspaceId) {
      report({ kind: "failed", title, status: "사이드패널에서 워크스페이스를 먼저 고르세요.", answer: null, note });
      return;
    }
    const requestId = newRequestId();
    this.set({ message: { kind: "pending", title, status: "AI에게 묻는 중…", answer: null, note, requestId } });
    let stopFollowing = () => {};
    try {
      // The answer shows while it is written, as long as this request owns the panel.
      stopFollowing = this.host.daemon.subscribe<{ text: string }>(explainStream, { requestId }, ({ text }) => {
        const current = this.state.message;
        if (this.latestRequest === request && current?.kind === "pending") this.set({ message: { ...current, answer: text } });
      });
      const result = await work(workspaceId, requestId);
      if (result.failure) {
        report({ kind: "failed", title, status: result.failure, answer: result.answer, note });
        return;
      }
      report({ kind: "saved", title, status: "각주에 반영했습니다.", answer: result.answer, note: result.note });
    } catch (cause) {
      report({ kind: "failed", title, status: `요청 실패: ${describe(cause)}`, answer: null, note });
    } finally {
      stopFollowing();
    }
  }
}

/** A note's own words, without its title and follow-ups, as the plugin's `commentText`. */
function commentText(note: Footnote): string {
  const first = splitFollowUps(note.content)[0] ?? "";
  return (splitTitle(first)?.body ?? first).trim();
}

function newRequestId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function shortTitle(title: string): string {
  return title.length > 40 ? `${title.slice(0, 40)}…` : title;
}

/** The controllers of the pages seen so far, by page URL. */
export class Pages {
  private readonly pages = new Map<string, PageNotes>();

  constructor(private readonly host: Host) {}

  get(url: string): PageNotes {
    let page = this.pages.get(url);
    if (!page) this.pages.set(url, (page = new PageNotes(url, this.host)));
    return page;
  }

  /** Shows a short note in the side panel. */
  notify(text: string): void {
    this.host.toast(text);
  }

  /** Rereads every known page, as after a reconnect. */
  reloadAll(): void {
    for (const page of this.pages.values()) void page.load(true);
  }
}

export type { PageNotes };
