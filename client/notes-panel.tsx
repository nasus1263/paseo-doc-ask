import { type PluginWorkspacePanelProps, useRpc, useSettings, useWorkspace } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { type NativeScrollEvent, type NativeSyntheticEvent, Pressable, ScrollView, Text, View } from "react-native";
import { IconButton, type PressState } from "./controls";
import { type FootnoteInstructions, NoteDetail, PromptModal } from "./doc-ask-panel";
import { openBookmarksPanel } from "./host";
import { NoteTitle } from "./note-title";
import { type NotesSnapshot, useNotes } from "./notes-store";
import { explainCancelRpc, explainSessionRpc, promptSettings, resetRpc } from "../shared/explain";
import { directoryOf } from "../shared/links";
import { type Footnote, plainLine, splitTitle } from "../shared/markdown";

/** Height of the footnote list: about eight one-line rows. */
const LIST_HEIGHT = 240;

/**
 * The side "주석" panel: the open footnote of the document viewer last used, and that document's
 * footnote list. Selecting a footnote in the list jumps to it in the document.
 */
export function NotesPanel({ theme, layout, workspaceId, navigation }: PluginWorkspacePanelProps) {
  const notes = useNotes();
  const pad = layout.compact ? 12 : 14;
  // Opening a note from the list puts the cursor in its follow-up field.
  const [focusRequest, setFocusRequest] = useState(0);
  // Each document or agent tab keeps its own list scroll position, and each footnote (질문,
  // 지시, …) opened below it its own detail position, in memory only.
  const scrollKey = notes && notes.workspaceId === workspaceId ? `${workspaceId}
${notes.path}` : null;
  const list = useRememberedScroll(scrollKey && `${scrollKey}
list`);
  const detail = useRememberedScroll(scrollKey && `${scrollKey}
detail
${notes?.message?.note ?? ""}`);
  const root = useWorkspace(workspaceId, (workspace) => workspace.directory);
  // A question being answered can be canceled, or its explainer session opened to watch it.
  const toast = useToast();
  const cancel = useRpc(explainCancelRpc);
  const findSession = useRpc(explainSessionRpc);
  const pendingRequest = notes?.message?.kind === "pending" ? notes.message.requestId : undefined;
  const failedWith = (what: string, cause: unknown) =>
    toast.error(`${what}: ${cause instanceof Error ? cause.message : String(cause)}`);
  const cancelRequest = async (requestId: string) => {
    try {
      const { canceled } = await cancel({ requestId });
      if (!canceled) toast.show("이미 끝난 질문입니다.");
    } catch (cause) {
      failedWith("질문을 취소하지 못했습니다", cause);
    }
  };
  const openSession = async (requestId: string) => {
    try {
      const { agentId } = await findSession({ requestId });
      if (agentId) navigation?.openAgent({ agentId });
      else toast.show("아직 비어 있는 해설 세션을 기다리는 중입니다.");
    } catch (cause) {
      failedWith("세션을 열지 못했습니다", cause);
    }
  };
  // A relative image path is read against the document's folder, then the workspace's.
  const documentPath = notes?.path.startsWith("agent:") ? null : (notes?.path ?? null);
  const imageBases = useMemo(
    () => [...(documentPath ? [directoryOf(documentPath)] : []), ...(root ? [root] : [])],
    [documentPath, root],
  );
  const styles = useMemo(
    () => ({
      screen: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 },
      empty: { padding: pad, gap: 8 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 },
      /** A header bar like Paseo's panel headers: the document name over a bottom border. */
      header: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        paddingHorizontal: pad,
        height: 36,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      },
      document: { flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: 13 },
      /** The footnote list keeps one height, scrolling inside, so the detail below stays put. */
      list: {
        height: LIST_HEIGHT,
        flexGrow: 0,
        flexShrink: 0,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      },
      listContent: { paddingVertical: 4 },
      section: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        paddingHorizontal: pad,
        paddingTop: 8,
        paddingBottom: 4,
      },
      sectionLabel: { color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "500" as const },
      sectionCount: { color: theme.colors.foregroundMuted, fontSize: 12, opacity: 0.7 },
      listEmpty: { color: theme.colors.foregroundMuted, fontSize: 13, paddingHorizontal: pad, paddingVertical: 6 },
      text: { color: theme.colors.foreground, fontSize: 13 },
      row: {
        flexDirection: "row" as const,
        alignItems: "flex-start" as const,
        gap: 8,
        paddingHorizontal: pad,
        paddingVertical: 5,
      },
      number: {
        color: theme.colors.foregroundMuted,
        fontSize: 12,
        minWidth: 18,
        textAlign: "right" as const,
        paddingTop: 2,
      },
      // The number column's text, centred in the sent toggle instead.
      mark: { minWidth: 0, paddingTop: 0, textAlign: "center" as const, lineHeight: 18 },
      body: { flex: 1, minWidth: 0, gap: 2 },
      memo: { color: theme.colors.foregroundMuted, fontSize: 12 },
      detailScroll: { flex: 1, minHeight: 0 },
      detail: { padding: pad },
    }),
    [theme, pad],
  );

  // An AI footnote of an agent conversation takes instructions on its passages.
  const instructions = useMemo((): FootnoteInstructions | undefined => {
    const { addComment, editComment, commentText, removeComment } = notes?.actions ?? {};
    const label = notes?.message?.note;
    const opened = label === undefined ? undefined : notes?.notes.find((n) => n.label === label);
    if (!addComment || !editComment || !commentText || !removeComment || !opened || opened.meta.comment) return undefined;
    return {
      notes: notes?.notes.filter((n) => n.meta.footnote?.label === opened.label) ?? [],
      add: addComment,
      edit: editComment,
      text: commentText,
      remove: removeComment,
    };
  }, [notes]);

  if (!notes || notes.workspaceId !== workspaceId) {
    return (
      <View style={styles.screen}>
        <View style={styles.empty}>
          <Text style={styles.muted}>
            문서 질문 패널로 연 문서나, AI 답변에 각주를 단 대화가 여기에 표시됩니다.
          </Text>
        </View>
      </View>
    );
  }

  const { message, actions, Dialogs } = notes;
  const openNote = message?.note === undefined ? undefined : notes.notes.find((n) => n.label === message.note);
  // The reader's own instructions are listed apart, on an agent answer and on a document alike.
  const chat = notes.path.startsWith("agent:");
  const ownLabel = "지시";
  // What an instruction goes out with: the next message, or on a document the next question.
  const next = chat ? "다음 메시지" : "다음 질문";
  const footnotes = notes.notes.filter((note) => !note.meta.comment);
  // Instructions still to go come first; those already sent follow, muted.
  const own = notes.notes
    .filter((note) => note.meta.comment)
    .sort((a, b) => Number(a.meta.sent ?? false) - Number(b.meta.sent ?? false));

  // A sent instruction is struck through instead of labelled.
  const struck = { color: theme.colors.foregroundMuted, textDecorationLine: "line-through" as const };

  const row = (note: Footnote) => {
    const [title = "", ...rest] = note.content.split("\n");
    // An instruction shows no number in the answer: list it by its text, then its passage.
    const instruction = note.meta.comment === true;
    const sent = instruction && note.meta.sent === true;
    const active = note.label === message?.note;
    return (
      <Pressable
        key={note.label}
        accessibilityRole="button"
        accessibilityLabel={instruction ? (sent ? "보낸 지시로 이동" : "지시로 이동") : `각주 ${note.number}로 이동`}
        style={({ pressed, hovered }: PressState) => [
          styles.row,
          {
            backgroundColor:
              active || pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : "transparent",
          },
        ]}
        // Clicking the open item again closes it.
        onPress={() => {
          if (active) return actions.closeMessage();
          actions.openNote(note.label);
          setFocusRequest((n) => n + 1);
        }}
      >
        {instruction && actions.toggleSent ? (
          // The mark switches whether the instruction counts as sent.
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={sent ? "보내지 않은 것으로 표시" : "보낸 것으로 표시"}
            onPress={() => actions.toggleSent?.(note.label)}
            // A square as wide as the number column, centred on the first line of text.
            style={({ hovered }: PressState) => ({
              width: 18,
              height: 18,
              borderRadius: 4,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: hovered ? theme.colors.surface2 : "transparent",
            })}
          >
            <Text style={[styles.number, styles.mark, sent && { color: theme.colors.accent }]}>{sent ? "✓" : "•"}</Text>
          </Pressable>
        ) : (
          <Text style={[styles.number, sent && { color: theme.colors.accent }]}>
            {sent ? "✓" : instruction ? "•" : note.number}
          </Text>
        )}
        <View style={styles.body}>
          {instruction ? (
            <>
              <Text style={[styles.text, sent && struck]} numberOfLines={2}>
                {rest.join(" ").trim()}
              </Text>
              <Text style={[styles.memo, sent && struck]} numberOfLines={1}>
                {note.meta.footnote ? `각주(${note.meta.footnote.title}) 중 ` : ""}“
                {note.meta.footnote?.quote ?? note.meta.anchor?.quote ?? note.passage ?? title.replace(/\*\*/g, "")}”
              </Text>
            </>
          ) : (
            <>
              <ListTitle title={title} theme={theme} />
              {shownPassage(note, title) ? (
                // The dragged passage, lined up with the title text after its kind icon.
                <Text style={[styles.memo, { marginLeft: 20 }]} numberOfLines={1} ellipsizeMode="tail">
                  {shownPassage(note, title)}
                </Text>
              ) : null}
            </>
          )}
          {note.meta.memo ? (
            <Text style={styles.memo} numberOfLines={2}>
              메모: {note.meta.memo}
            </Text>
          ) : null}
        </View>
        {instruction && !note.meta.sent && actions.toggleExcluded ? (
          <IconButton
            icon={note.meta.excluded ? "Ban" : "Send"}
            label={note.meta.excluded ? `${next}에 포함 (지금: 제외)` : `${next}에서 제외 (지금: 포함)`}
            theme={theme}
            align="right"
            color={note.meta.excluded ? theme.colors.foregroundMuted : theme.colors.accent}
            onPress={() => actions.toggleExcluded?.(note.label)}
          />
        ) : null}
        {note.meta.bookmark ? <Icon name="Star" size={13} color={theme.colors.statusWarning} /> : null}
      </Pressable>
    );
  };

  // The header and the list stay put; only the open note below them scrolls.
  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <Icon name={chat ? "MessageSquare" : "FileText"} size={14} color={theme.colors.foregroundMuted} />
        <Text style={styles.document} numberOfLines={1}>
          {notes.name}
        </Text>
        <PanelTools workspaceId={workspaceId} theme={theme} commit={notes.commit} />
      </View>
      <ScrollView
        ref={list.ref}
        style={styles.list}
        contentContainerStyle={styles.listContent}
        nestedScrollEnabled
        onScroll={list.onScroll}
        scrollEventThrottle={100}
        onContentSizeChange={list.onContentSizeChange}
      >
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>각주</Text>
          <Text style={styles.sectionCount}>{footnotes.length}개</Text>
        </View>
        {footnotes.length === 0 ? (
          <Text style={styles.listEmpty}>아직 각주가 없습니다. 텍스트를 선택해 설명이나 질문을 요청하세요.</Text>
        ) : (
          footnotes.map(row)
        )}
        {own.length > 0 ? (
          <>
            <View style={styles.section}>
              <Text style={styles.sectionLabel}>{ownLabel}</Text>
              <Text style={styles.sectionCount}>{own.length}개</Text>
            </View>
            {own.map(row)}
          </>
        ) : null}
      </ScrollView>
      {message ? (
        <ScrollView
          ref={detail.ref}
          style={styles.detailScroll}
          contentContainerStyle={styles.detail}
          onScroll={detail.onScroll}
          scrollEventThrottle={100}
          // The view stays where it was scrolled while an answer is written and once it is saved.
          onContentSizeChange={() => void detail.onContentSizeChange()}
        >
          <NoteDetail
            message={message}
            theme={theme}
            note={openNote}
            onAsk={actions.ask}
            source={notes.path}
            onToggleBookmark={actions.toggleBookmark}
            onToggleExcluded={actions.toggleExcluded}
            onEditMemo={actions.editMemo}
            onDelete={actions.deleteNote}
            imageBases={imageBases}
            focusRequest={focusRequest}
            instructions={instructions}
            onCancel={pendingRequest ? () => void cancelRequest(pendingRequest) : undefined}
            onOpenSession={pendingRequest && navigation ? () => void openSession(pendingRequest) : undefined}
          />
        </ScrollView>
      ) : null}
      {Dialogs ? <Dialogs theme={theme} /> : null}
    </View>
  );
}

/** Scroll offsets of the panel's list and detail, by the tab they belong to. */
const savedScroll = new Map<string, number>();
/** How long after a tab switch a content resize may still move the view to the saved offset. */
const RESTORE_WINDOW_MS = 300;

/**
 * Saves a ScrollView's offset under `key` and puts it back when `key` returns. While the view
 * re-renders for another tab, the browser clamps the offset and reports scrolls; those are not
 * saved until the restore lands.
 */
function useRememberedScroll(key: string | null) {
  const ref = useRef<ScrollView>(null);
  const restoring = useRef(false);
  const restore = () => {
    if (key) ref.current?.scrollTo({ y: savedScroll.get(key) ?? 0, animated: false });
  };
  useLayoutEffect(() => {
    restoring.current = true;
    restore();
    const timer = setTimeout(() => {
      restoring.current = false;
    }, RESTORE_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [key]);
  return {
    ref,
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (key && !restoring.current) savedScroll.set(key, event.nativeEvent.contentOffset.y);
    },
    /** Re-applies a pending restore once the content has laid out. True when it did. */
    onContentSizeChange: (): boolean => {
      if (!restoring.current) return false;
      restoring.current = false;
      restore();
      return true;
    },
  };
}

/** A list row's title: the kind's icon and the subject, or the line as written. */
function ListTitle({ title, theme }: { title: string; theme: PluginWorkspacePanelProps["theme"] }) {
  const titled = splitTitle(title);
  if (!titled) {
    return (
      <Text style={{ color: theme.colors.foreground, fontSize: 13 }} numberOfLines={2}>
        {title.replace(/\*\*/g, "")}
      </Text>
    );
  }
  return <NoteTitle kind={titled.kind} subject={titled.subject} theme={theme} bold={false} lines={2} />;
}

/**
 * The side panel's header tools: the workspace's bookmarks, 각주 커밋 for the open document,
 * the prompt sent with every question (marked while one is set), and a fresh explainer session.
 */
function PanelTools({
  workspaceId,
  theme,
  commit,
}: {
  workspaceId: string;
  theme: PluginWorkspacePanelProps["theme"];
  commit: NotesSnapshot["commit"];
}) {
  const toast = useToast();
  const prompt = useSettings(promptSettings);
  const hasPrompt = prompt.status === "ready" && prompt.values.extraPrompt.trim() !== "";
  const [promptOpen, setPromptOpen] = useState(false);
  const reset = useRpc(resetRpc);
  const [resetting, setResetting] = useState(false);
  const resetContext = async () => {
    if (resetting) return;
    setResetting(true);
    try {
      // Runs after any question in flight; the next question starts a fresh session.
      await reset({ workspaceId });
      toast.show("컨텍스트를 지웠습니다. 다음 요청부터 새 세션으로 시작합니다.", { variant: "success" });
    } catch (cause) {
      toast.error(`컨텍스트를 지우지 못했습니다: ${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      setResetting(false);
    }
  };
  return (
    <>
      <IconButton icon="Bookmark" label="워크스페이스 북마크 목록" theme={theme} onPress={() => openBookmarksPanel(workspaceId)} />
      {commit ? (
        <IconButton
          icon="GitCommitHorizontal"
          label={commit.busy ? "각주 커밋 중…" : "이 문서의 각주 변경만 git 커밋"}
          theme={theme}
          color={commit.busy ? theme.colors.accent : undefined}
          onPress={() => {
            if (!commit.busy) commit.run();
          }}
        />
      ) : null}
      <View>
        <IconButton
          icon="ScrollText"
          label={hasPrompt ? "함께 보낼 프롬프트 (설정됨)" : "함께 보낼 프롬프트 설정"}
          theme={theme}
          color={hasPrompt ? theme.colors.foreground : undefined}
          onPress={() => setPromptOpen(true)}
        />
        {hasPrompt ? (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              top: 4,
              right: 4,
              width: 6,
              height: 6,
              borderRadius: 3,
              backgroundColor: theme.colors.accent,
            }}
          />
        ) : null}
      </View>
      <IconButton
        icon="Eraser"
        label={resetting ? "컨텍스트 지우는 중…" : "해설 에이전트 컨텍스트 지우기"}
        theme={theme}
        color={resetting ? theme.colors.accent : undefined}
        onPress={() => void resetContext()}
      />
      <PromptModal open={promptOpen} theme={theme} onClose={() => setPromptOpen(false)} />
    </>
  );
}

/**
 * The dragged passage a list row shows under its title, or null when the title already is that
 * passage, as for a plain 설명: a question is titled by the question instead. A long passage is
 * cut short in the title, so its start is what must match.
 */
function shownPassage(note: Footnote, title: string): string | null {
  const passage = note.passage;
  if (!passage) return null;
  const subject = plainLine(splitTitle(title)?.subject ?? "").replace(/…$/, "");
  return subject && plainLine(passage).startsWith(subject) ? null : passage;
}
