import { useAgent, useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  annotateChat,
  answerAges,
  type AnswerInfo,
  chatNotes,
  chatNotesReadRpc,
  chatNotesWriteRpc,
  commentOnFootnote,
  type DirectiveEntry,
  markSent,
  sentDirectives,
  unsentComments,
  unsentDirectives,
} from "../shared/chat";
import { type AskMode, explainRpc, explainToEnd, explainWaitRpc } from "../shared/explain";
import {
  appendToFootnote,
  type Footnote,
  locateRendered,
  type NoteMeta,
  removeFootnote,
  replaceFootnoteBody,
  setNoteMeta,
  splitFollowUps,
  splitTitle,
  toggledBookmark,
} from "../shared/markdown";
import { DeleteNoteModal, MemoModal, QuestionModal, shortTitle, type Theme } from "./doc-ask-panel";
import { followAnswer, newRequestId, openNotesPanel, recentTimeline } from "./host";
import { type Message, type NotesActions, publishNotes, refreshNotes } from "./notes-store";

/**
 * Footnotes on one agent's messages. Every message row of the agent shares one controller; it
 * owns the agent's footnote file contents, the requests in flight, and the side panel state.
 */

type Read = (input: { agentId: string }) => Promise<{ text: string }>;
type Write = (input: { agentId: string; text: string; base: string }) => Promise<{ status: "written" | "conflict" }>;
type ExplainInput = Parameters<ReturnType<typeof useRpc<typeof explainRpc.input, typeof explainRpc.output>>>[0];
type Explain = (input: ExplainInput & { requestId: string }) => Promise<{ answer: string }>;

interface Deps {
  read: Read;
  write: Write;
  explain: Explain;
  toast: ReturnType<typeof useToast>;
  workspaceId: string | null;
  title: string | null;
}

/** A dialog the side panel shows for this agent. */
type Dialog =
  | { kind: "question"; label: string; selected: string }
  | { kind: "memo"; label: string }
  | { kind: "delete"; label: string };

interface State {
  /** The footnote file contents; null until loaded. */
  text: string | null;
  message: Message | null;
  dialog: Dialog | null;
}

/** A selection in a message: the message, its source, and where the selection sat. */
export interface MessageSelection {
  key: string;
  source: string;
  selected: string;
  /** Kept characters before the selection in the rendered message. */
  hint: number;
}

/** How many timeline entries are read back to count turns; answers further back show no age. */
const TIMELINE_LOOKBACK = 500;
/** How long footnote and answer changes settle before the turns are read again. */
const AGES_DELAY_MS = 300;

const MODE_LABEL: Record<AskMode, string> = { term: "설명", question: "질문", visual: "시각화" };

class ChatController {
  readonly owner = Symbol("doc-ask-chat");
  state: State = { text: null, message: null, dialog: null };
  private deps: Deps | null = null;
  private loading = false;
  /** The newest request; it owns the side panel's message. */
  private latestRequest = 0;
  /** The footnote file update in progress, which the next one waits for. */
  private updating: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  /** Message rows that can scroll a footnote into view, by message key. */
  private readonly revealers = new Map<string, (number: number) => void>();
  readonly actions: NotesActions;

  constructor(readonly agentId: string) {
    this.actions = {
      ask: (selection, mode, question, images) => {
        if (mode === "question" && !question)
          this.set({ dialog: { kind: "question", label: selection.label, selected: selection.text } });
        else return this.askNote(selection.label, selection.text, mode, question, selection.whole, images);
      },
      toggleBookmark: (label) => void this.changeMeta(label, toggledBookmark),
      toggleExcluded: (label) => void this.changeMeta(label, (meta) => ({ ...meta, excluded: !meta.excluded })),
      toggleSent: (label) => void this.changeMeta(label, (meta) => ({ ...meta, sent: !meta.sent })),
      addComment: (selection, comment, { excluded, images }) =>
        this.addFootnoteComment(selection.label, selection.text, comment, excluded, images),
      editComment: (label, comment, { excluded, images }) => this.editComment(label, comment, excluded, images),
      commentText: (label) => this.commentText(label),
      removeComment: (label) => this.removeNote(label),
      editMemo: (label) => this.set({ dialog: { kind: "memo", label } }),
      deleteNote: (label) => this.set({ dialog: { kind: "delete", label } }),
      openNote: (label) => this.openNote(label),
      closeMessage: () => {
        // Closed by the reader: an answer arriving later does not reopen it.
        this.latestRequest++;
        this.set({ message: null });
      },
    };
  }

  bind(deps: Deps): void {
    this.deps = deps;
    if (this.state.text === null && !this.loading) {
      this.loading = true;
      deps
        .read({ agentId: this.agentId })
        .then(({ text }) => this.set({ text }))
        .catch(() => this.set({ text: "" }))
        .finally(() => {
          this.loading = false;
        });
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The agent's footnotes, parsed once per change of the file and shared by every message row. */
  notes(): Footnote[] {
    const text = this.state.text ?? "";
    if (this.parsed?.text !== text) this.parsed = { text, notes: chatNotes(text) };
    return this.parsed.notes;
  }
  private parsed: { text: string; notes: Footnote[] } | null = null;

  /** The completed answers drawn so far: text by message key. */
  private readonly answers = new Map<string, string>();
  /** How many turns ago each answer came, as last read from the timeline. */
  private ages = new Map<string, number>();
  private agesTimer: ReturnType<typeof setTimeout> | null = null;

  noteAnswer(key: string, text: string): void {
    if (this.answers.get(key) === text) return;
    this.answers.set(key, text);
    this.refreshAges();
    notifyChange(this.agentId);
  }

  /** The reader's unsent comments on every answer, to go out with their next message. */
  outgoingComments(): ReturnType<typeof unsentComments> {
    if (this.state.text === null) return null;
    return unsentComments(this.notes(), this.answerInfo());
  }

  /** Every unsent instruction, held back or not, for a list the reader switches them in. */
  directiveEntries(): DirectiveEntry[] {
    if (this.state.text === null) return [];
    return unsentDirectives(this.notes(), this.answerInfo());
  }

  /** The instructions a sent attachment with `text` carried; `labels` from its link, if it has them. */
  sentDirectiveEntries(text: string, labels: readonly string[] | null): DirectiveEntry[] {
    return sentDirectives(this.notes(), text, labels);
  }

  private answerInfo(): Map<string, AnswerInfo> {
    const answers = new Map<string, AnswerInfo>();
    for (const [key, text] of this.answers) answers.set(key, { text });
    for (const [key, turnsAgo] of this.ages) answers.set(key, { ...answers.get(key), turnsAgo });
    return answers;
  }

  /**
   * Rereads, shortly, how many turns ago each answer came. The send hook cannot wait, so it uses
   * what this last read; after a new answer or a change of the footnotes it is current. It reads
   * even with no comments waiting, so a comment made and sent at once already has its answer's age.
   */
  private refreshAges(): void {
    if (this.agesTimer) clearTimeout(this.agesTimer);
    this.agesTimer = setTimeout(() => {
      this.agesTimer = null;
      recentTimeline(this.agentId, TIMELINE_LOOKBACK)
        .then((items) => {
          this.ages = answerAges(items);
          notifyChange(this.agentId);
        })
        .catch((cause: unknown) => console.error("[doc-ask] Could not read the conversation turns", cause));
    }, AGES_DELAY_MS);
  }

  /** Records that comments `labels` went out, so the next message does not repeat them. */
  async markCommentsSent(labels: readonly string[]): Promise<void> {
    const failure = await this.update((latest) => markSent(latest, labels), "지시를 찾지 못했습니다.");
    if (failure) console.error(`[doc-ask] Could not mark comments sent: ${failure}`);
  }

  registerRevealer(key: string, reveal: (number: number) => void): () => void {
    this.revealers.set(key, reveal);
    return () => {
      if (this.revealers.get(key) === reveal) this.revealers.delete(key);
    };
  }

  private set(change: Partial<State>): void {
    const textChanged = change.text !== undefined && change.text !== this.state.text;
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
    if (textChanged) {
      notifyChange(this.agentId);
      this.refreshAges();
    }
    refreshNotes(this.snapshot());
  }

  private snapshot() {
    return {
      owner: this.owner,
      workspaceId: this.deps?.workspaceId ?? "",
      path: `agent:${this.agentId}`,
      name: this.deps?.title ? `대화: ${this.deps.title}` : "대화",
      notes: this.notes(),
      message: this.state.message,
      actions: this.actions,
      Dialogs: this.Dialogs,
    };
  }

  /** Message rows of this agent now on screen. */
  private shownRows = 0;

  /**
   * A row came on screen or left it. The first row to show means the agent's tab was opened,
   * so the side panel follows this conversation, without opening it.
   */
  rowShown(shown: boolean): void {
    const before = this.shownRows;
    this.shownRows = Math.max(0, before + (shown ? 1 : -1));
    if (before === 0 && this.shownRows > 0) publishNotes(this.snapshot());
  }

  /** Makes the side panel follow this conversation and opens it. */
  private showSidePanel(): void {
    publishNotes(this.snapshot());
    if (this.deps?.workspaceId) openNotesPanel(this.deps.workspaceId);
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
    this.showSidePanel();
    const key = note.meta.anchor?.message;
    if (key) this.revealers.get(key)?.(note.number);
  }

  openNoteByNumber(number: number): void {
    const note = this.notes().find((n) => n.number === number);
    if (note) this.openNote(note.label);
  }

  /**
   * Reads the newest footnotes, applies `change`, and writes them if nobody wrote meanwhile.
   * Updates run one at a time, so answers arriving together do not overwrite each other.
   */
  private update(change: (text: string) => string | null, missing: string): Promise<string | null> {
    const run = this.updating.then(() => this.applyUpdate(change, missing));
    this.updating = run.catch(() => undefined);
    return run;
  }

  private async applyUpdate(change: (text: string) => string | null, missing: string): Promise<string | null> {
    if (!this.deps) return "연결되지 않았습니다.";
    const { text: latest } = await this.deps.read({ agentId: this.agentId });
    const next = change(latest);
    if (next === null) return missing;
    const { status } = await this.deps.write({ agentId: this.agentId, text: next, base: latest });
    if (status === "conflict") return "저장 실패: 그사이 각주가 변경되었습니다. 다시 시도해 주세요.";
    this.set({ text: next });
    return null;
  }

  /** Explains or answers a question about a selection in a message, adding a footnote. */
  async askMessage(selection: MessageSelection, mode: AskMode, question?: string, images?: string[]): Promise<void> {
    const range = locateRendered(selection.source, selection.selected, selection.hint);
    const label = MODE_LABEL[mode];
    const subject = mode === "question" && question ? question : selection.selected;
    const title = `${label}: ${subject}`;
    if (!range) {
      this.set({ message: { kind: "failed", title, status: "선택한 부분을 메시지에서 찾지 못했습니다.", answer: null } });
      this.showSidePanel();
      return;
    }
    await this.run(title, undefined, async (deps, requestId) => {
      const { answer } = await deps.explain({
        workspaceId: deps.workspaceId ?? "",
        path: `agent:${this.agentId}`,
        document: selection.source,
        selection: selection.selected,
        mode,
        question,
        requestId,
        ...(images?.length ? { images } : {}),
      });
      let id = "";
      const failure = await this.update((latest) => {
        const result = annotateChat(latest, selection.source, selection.key, range, label, subject, answer);
        id = result.id;
        return result.comments;
      }, "");
      return { answer, failure, note: id };
    });
  }

  /**
   * Adds the reader's own comment on a selection in a message. Nothing is sent to the AI, and
   * footnotes on the same passage are kept. Returns an error message, or null when saved.
   * Pasted `images` are only kept with the instruction: Paseo gives plugins no way to attach an
   * image to the message the instruction goes out with.
   */
  async addComment(
    selection: MessageSelection,
    comment: string,
    excluded = false,
    images: string[] = [],
  ): Promise<string | null> {
    const range = locateRendered(selection.source, selection.selected, selection.hint);
    if (!range) return "선택한 부분을 메시지에서 찾지 못했습니다.";
    try {
      return await this.update(
        (latest) =>
          annotateChat(latest, selection.source, selection.key, range, "지시", selection.selected, comment, {
            comment: true,
            excluded,
            images,
          }).comments,
        "",
      );
    } catch (cause) {
      return `저장 실패: ${cause instanceof Error ? cause.message : String(cause)}`;
    }
  }

  /**
   * Adds the reader's instruction on `quote`, a passage of footnote `parentLabel` shown in the
   * side panel. Returns an error message, or null when saved.
   */
  async addFootnoteComment(
    parentLabel: string,
    quote: string,
    comment: string,
    excluded = false,
    images: string[] = [],
  ): Promise<string | null> {
    try {
      return await this.update(
        (latest) => commentOnFootnote(latest, parentLabel, quote, comment, { excluded, images })?.comments ?? null,
        "이 각주를 찾지 못했습니다.",
      );
    } catch (cause) {
      return `저장 실패: ${cause instanceof Error ? cause.message : String(cause)}`;
    }
  }

  /**
   * Rewrites the reader's instruction `label`. An edited instruction counts as unsent again, so
   * the new wording goes out with the next message. Returns an error message, or null when saved.
   */
  async editComment(label: string, comment: string, excluded?: boolean, images?: string[]): Promise<string | null> {
    const meta = this.notes().find((n) => n.label === label)?.meta ?? {};
    try {
      return await this.update((latest) => {
        const edited = replaceFootnoteBody(latest, label, comment);
        return edited === null
          ? null
          : setNoteMeta(edited, label, {
              ...meta,
              sent: false,
              excluded: excluded ?? meta.excluded,
              images: images ?? meta.images,
            });
      }, "이 지시를 찾지 못했습니다.");
    } catch (cause) {
      return `저장 실패: ${cause instanceof Error ? cause.message : String(cause)}`;
    }
  }

  /** The text of the reader's instruction `label`, without its title and follow-ups. */
  commentText(label: string): string {
    const note = this.notes().find((n) => n.label === label);
    if (!note) return "";
    const first = splitFollowUps(note.content)[0] ?? "";
    return (splitTitle(first)?.body ?? first).trim();
  }

  /** A follow-up on a footnote shown in the side panel; the answer joins that footnote. */
  async askNote(
    labelOfNote: string,
    selected: string,
    mode: AskMode,
    question?: string,
    whole = false,
    images?: string[],
  ): Promise<void> {
    const label = MODE_LABEL[mode];
    const subject = mode === "question" && question ? question : selected;
    const footnote = this.notes().find((n) => n.label === labelOfNote);
    const context = footnote?.content;
    await this.run(`${label}: ${subject}`, labelOfNote, async (deps, requestId) => {
      const { answer } = await deps.explain({
        workspaceId: deps.workspaceId ?? "",
        path: `agent:${this.agentId}`,
        document: context ?? "",
        selection: selected,
        mode,
        question,
        context,
        passage: footnote?.passage,
        requestId,
        ...(images?.length ? { images } : {}),
      });
      const failure = await this.update(
        (latest) =>
          appendToFootnote(latest, labelOfNote, label, subject, answer, whole ? undefined : selected),
        "저장 실패: 이 각주를 찾지 못했습니다.",
      );
      return { answer, failure, note: labelOfNote };
    });
  }

  private async run(
    title: string,
    note: string | undefined,
    work: (
      deps: Deps,
      requestId: string,
    ) => Promise<{ answer: string; failure: string | null; note: string }>,
  ): Promise<void> {
    const deps = this.deps;
    if (!deps?.workspaceId) return;
    // Requests run together; the side panel shows the newest, older ones report by toast.
    const request = ++this.latestRequest;
    const report = (message: Message) => {
      if (this.latestRequest === request) this.set({ message });
      else if (message.kind === "failed") deps.toast.error(`${shortTitle(title)} — ${message.status}`);
      else deps.toast.show(`${shortTitle(title)} — ${message.status}`, { variant: "success" });
    };
    const requestId = newRequestId();
    this.set({ message: { kind: "pending", title, status: "AI에게 묻는 중…", answer: null, note, requestId } });
    this.showSidePanel();
    // The answer shows while it is written, as long as this request owns the panel.
    const stopFollowing = followAnswer(requestId, (draft) => {
      const current = this.state.message;
      if (this.latestRequest === request && current?.kind === "pending") this.set({ message: { ...current, answer: draft } });
    });
    try {
      const result = await work(deps, requestId);
      if (result.failure) {
        report({ kind: "failed", title, status: result.failure, answer: result.answer, note });
        return;
      }
      report({ kind: "saved", title, status: "각주에 반영했습니다.", answer: result.answer, note: result.note });
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      report({ kind: "failed", title, status: `요청 실패: ${reason}`, answer: null, note });
    } finally {
      stopFollowing();
    }
  }

  async changeMeta(label: string, change: (meta: NoteMeta) => NoteMeta): Promise<boolean> {
    const current = this.notes().find((n) => n.label === label)?.meta ?? {};
    const failure = await this.update((latest) => setNoteMeta(latest, label, change(current)), "이 각주를 찾지 못했습니다.");
    if (failure) this.set({ message: { kind: "failed", title: "", status: failure, answer: null, note: label } });
    return failure === null;
  }

  async removeNote(label: string): Promise<boolean> {
    const failure = await this.update((latest) => {
      const removed = removeFootnote("", latest, label);
      return removed.found ? removed.comments : null;
    }, "이 각주를 찾지 못했습니다.");
    if (failure) {
      this.set({ message: { kind: "failed", title: "", status: failure, answer: null } });
      return false;
    }
    if (this.state.message?.note === label) this.set({ message: null });
    return true;
  }

  /** The side panel's dialogs for this conversation. */
  readonly Dialogs = ({ theme }: { theme: Theme }) => {
    const { dialog } = useChatState(this);
    const note = dialog ? (this.notes().find((n) => n.label === dialog.label) ?? null) : null;
    const close = () => this.set({ dialog: null });
    return (
      <>
        <QuestionModal
          selected={dialog?.kind === "question" ? dialog.selected : null}
          theme={theme}
          onClose={close}
          onSubmit={(question) => {
            if (dialog?.kind === "question") void this.askNote(dialog.label, dialog.selected, "question", question);
            close();
          }}
        />
        <MemoModal
          memo={dialog?.kind === "memo" ? (note?.meta.memo ?? "") : null}
          theme={theme}
          onClose={close}
          onSave={async (memo) => {
            if (dialog?.kind === "memo" && (await this.changeMeta(dialog.label, (meta) => ({ ...meta, memo })))) close();
          }}
        />
        <DeleteNoteModal
          note={dialog?.kind === "delete" ? note : null}
          theme={theme}
          onClose={close}
          onConfirm={async () => {
            if (dialog?.kind === "delete" && (await this.removeNote(dialog.label))) close();
          }}
        />
      </>
    );
  };
}

const controllers = new Map<string, ChatController>();
const changeListeners = new Set<(agentId: string) => void>();

function notifyChange(agentId: string): void {
  for (const listener of changeListeners) listener(agentId);
}

/** Calls `listener` when an agent's footnotes or latest answer change. */
export function onChatChange(listener: (agentId: string) => void): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

/** The agents with a controller, as one array per change so React can compare it. */
let agentIds: readonly string[] = [];

function controllerFor(agentId: string): ChatController {
  let controller = controllers.get(agentId);
  if (!controller) {
    controllers.set(agentId, (controller = new ChatController(agentId)));
    agentIds = [...controllers.keys()];
    // Controllers are made while rows render; listeners may set state, so tell them after.
    void Promise.resolve().then(() => notifyChange(agentId));
  }
  return controller;
}

/** The agents one of whose answers has been drawn; changes come through `onChatChange`. */
export function chatAgentIds(): readonly string[] {
  return agentIds;
}

/** The controller of `agentId` if one of its answers has been drawn. */
export function existingChatController(agentId: string): ChatController | undefined {
  return controllers.get(agentId);
}

function useChatState(controller: ChatController): State {
  return useSyncExternalStore(controller.subscribe, () => controller.state);
}

/** The controller of `agentId`'s footnotes, bound to this component's host connection. */
export function useChatController(agentId: string): { controller: ChatController; notes: Footnote[] } {
  const controller = controllerFor(agentId);
  const read = useRpc(chatNotesReadRpc);
  const write = useRpc(chatNotesWriteRpc);
  const startExplain = useRpc(explainRpc);
  const waitExplain = useRpc(explainWaitRpc);
  const explain = useCallback<Explain>(
    (input) => explainToEnd(startExplain, waitExplain, input),
    [startExplain, waitExplain],
  );
  const toast = useToast();
  const agent = useAgent(agentId, (snapshot) => ({ workspaceId: snapshot.workspaceId, title: snapshot.title }));
  useEffect(() => {
    controller.bind({ read, write, explain, toast, workspaceId: agent?.workspaceId ?? null, title: agent?.title ?? null });
  }, [agent?.title, agent?.workspaceId, controller, explain, read, toast, write]);
  // Rows follow the footnote file only, not the request status or dialogs, so a request in
  // flight does not re-render every message.
  const notes = useSyncExternalStore(controller.subscribe, () => controller.notes());
  return { controller, notes };
}
