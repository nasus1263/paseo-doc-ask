import { type ClipboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { chatNotes } from "../../../shared/chat";
import { type Footnote, splitFollowUps, splitTitle } from "../../../shared/markdown";
import { AUTO, type AskMode, type Asking, type PanelRequest, type PanelState, type PastedImage, type UrlRule } from "../messages";
import { type Attached, pastedFiles, readPasted } from "../pasted-images";
import { attachTextareaKeys, textareaKeysRef } from "../textarea-keys";
import { localPathOf } from "./local-path";
import { Markdown } from "./markdown";
import { listModels, loadLlmSettings, originPattern, saveLlmSettings } from "../translate/llm";
import { DEFAULT_LLM, type LlmSettings } from "../translate/logic";

/**
 * The side panel: the 주석 panel of the plugin for the active tab's page. The background owns
 * the state; the panel draws it and sends the reader's actions back.
 */

type Send = (request: PanelRequest) => void;

function usePanel(): { state: PanelState | null; send: Send } {
  const [state, setState] = useState<PanelState | null>(null);
  const port = useRef<chrome.runtime.Port | null>(null);
  useEffect(() => {
    let closed = false;
    let windowId: number | undefined;
    const connect = () => {
      // The window in the name lets the background tell whether this window's panel is open.
      const next = chrome.runtime.connect({ name: `panel:${windowId}` });
      next.onMessage.addListener((message: PanelState) => setState(message));
      // The background worker may restart; reconnect to it.
      next.onDisconnect.addListener(() => {
        if (!closed) setTimeout(connect, 300);
      });
      port.current = next;
    };
    void chrome.windows.getCurrent().then((current) => {
      windowId = current.id;
      if (!closed) connect();
    });
    return () => {
      closed = true;
      port.current?.disconnect();
    };
  }, []);
  const send = useCallback<Send>((request) => port.current?.postMessage(request), []);
  return { state, send };
}

function App() {
  const { state, send } = usePanel();
  const notes = useMemo(() => chatNotes(state?.notesText ?? ""), [state?.notesText]);
  // Opens by itself while nothing is set up, until the reader closes it.
  const [settingsOpen, setSettingsOpen] = useState<boolean | null>(null);
  // Local paths in answers open on the daemon's machine, as in the plugin's notes panel.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest(".markdown")) return;
      const link = target.closest("a[href]");
      const code = link ? null : target.closest("code");
      if (!link && (!code || code.closest("pre"))) return;
      const path = link ? localPathOf(link.getAttribute("href") ?? "", "link") : localPathOf(code?.textContent ?? "", "code");
      if (!path) return;
      event.preventDefault();
      send({ type: "path.open", path });
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [send]);
  if (!state) return <div className="empty">불러오는 중…</div>;
  const needsSettings = settingsOpen ?? state.connection.status === "unset";
  return (
    <div className="app">
      <Header state={state} send={send} onSettings={() => setSettingsOpen(true)} />
      {/* A password error means the daemon already accepted the origin. */}
      {!state.everConnected &&
        state.connection.status !== "connected" &&
        !/password/i.test(state.connection.error ?? "") && <OriginSetup origin={state.origin} />}
      {needsSettings && <Settings state={state} send={send} onDone={() => setSettingsOpen(false)} />}
      {state.page ? (
        <>
          <div className="page" title={state.page.url}>
            {state.page.title}
          </div>
          <NotesList
            page={state.page.url}
            notes={notes}
            openLabel={state.message?.note}
            send={send}
            loading={state.notesText === null}
          />
          <MessageArea state={state} notes={notes} send={send} />
        </>
      ) : (
        <div className="empty">웹 페이지 탭에서 텍스트를 드래그해 질문하세요.</div>
      )}
      <Toast toast={state.toast} />
      <PermissionDialog state={state} send={send} />
    </div>
  );
}

const STATUS_LABEL: Record<PanelState["connection"]["status"], string> = {
  unset: "설정 필요",
  connecting: "연결 중",
  connected: "연결됨",
  disconnected: "끊김",
  error: "오류",
};

function Header({ state, send, onSettings }: { state: PanelState; send: Send; onSettings: () => void }) {
  const { status, error } = state.connection;
  return (
    <div className="header">
      <span className={`dot ${status}`} title={error ?? STATUS_LABEL[status]} />
      <select
        value={state.workspaceId}
        onChange={(event) => send({ type: "workspace.select", id: event.target.value })}
        disabled={status !== "connected"}
        title="해설 에이전트가 일할 워크스페이스"
      >
        <option value={AUTO}>자동 (URL 규칙 · 파일 경로 · 웹 기본)</option>
        {state.workspaceId !== AUTO && !state.workspaces.some((w) => w.id === state.workspaceId) && (
          <option value={state.workspaceId}>{state.workspaceId}</option>
        )}
        {state.workspaces.map((workspace) => (
          <option key={workspace.id} value={workspace.id} title={workspace.directory}>
            {workspace.name}
          </option>
        ))}
      </select>
      <IconButton title="워크스페이스 목록 새로고침" onClick={() => send({ type: "workspaces.refresh" })} icon={ICON.refresh} />
      <IconButton
        title="컨텍스트 지우기 (해설 에이전트 새 세션)"
        onClick={() => send({ type: "reset" })}
        icon={ICON.eraser}
        disabled={status !== "connected"}
      />
      <IconButton title="설정" onClick={onSettings} icon={ICON.gear} />
      {error && status !== "connected" && <div className="error-line">{error}</div>}
      {state.page && state.resolved && (
        <div className="resolved" title={state.resolved.id ?? "첫 질문 때 만듭니다"}>
          → {state.resolved.name} <span>· {state.resolved.reason}</span>
        </div>
      )}
    </div>
  );
}

/** The connection settings, in a modal, filled with what is stored. */
function Settings({ state, send, onDone }: { state: PanelState; send: Send; onDone: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [stored, setStored] = useState({ url: "", password: "" });
  const [rules, setRules] = useState<UrlRule[]>(state.rules);
  const [llm, setLlm] = useState<LlmSettings>(DEFAULT_LLM);
  const [llmTest, setLlmTest] = useState("");
  useEffect(() => void loadLlmSettings().then(setLlm), []);
  const setLlmField = (change: Partial<LlmSettings>) => setLlm((current) => ({ ...current, ...change }));
  /** Asks for the LLM server's origin; must run first in a click, while it is a user gesture. */
  const grantLlm = (): Promise<boolean> => {
    const origin = originPattern(llm.baseUrl);
    return origin ? chrome.permissions.request({ origins: [origin] }).catch(() => false) : Promise.resolve(false);
  };
  const testLlm = () => {
    setLlmTest("확인 중…");
    void grantLlm()
      .then(() => listModels(llm))
      .then(
        (models) => setLlmTest(models.length ? `연결됨: ${models.join(", ")}` : "연결됐지만 모델이 없습니다."),
        (cause: unknown) => setLlmTest(`실패: ${cause instanceof Error ? cause.message : String(cause)}`),
      );
  };
  useEffect(() => {
    void chrome.storage.local.get(["daemonUrl", "password"]).then((values) => {
      const saved = { url: (values.daemonUrl as string | undefined) ?? "", password: (values.password as string | undefined) ?? "" };
      setStored(saved);
      setUrl(saved.url || "ws://127.0.0.1:6767/ws");
      setPassword(saved.password);
    });
  }, []);
  const setRule = (index: number, change: Partial<UrlRule>) =>
    setRules((list) => list.map((rule, i) => (i === index ? { ...rule, ...change } : rule)));
  const pageOrigin = state.page && /^https?:/.test(state.page.url) ? `${new URL(state.page.url).origin}/` : null;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onDone();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDone]);
  if (url === null) return null;
  return (
    <div className="modal" onMouseDown={(event) => event.target === event.currentTarget && onDone()}>
    <form
      className="dialog settings"
      onSubmit={(event) => {
        event.preventDefault();
        void grantLlm();
        void saveLlmSettings(llm);
        send({ type: "rules.save", rules });
        // Reconnect only when the connection changed.
        if (url !== stored.url || password !== stored.password) send({ type: "settings.save", url, password });
        onDone();
      }}
    >
      <div className="dialog-title">설정</div>
      <label>
        데몬 주소
        <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="ws://127.0.0.1:6767/ws" />
      </label>
      <label>
        비밀번호
        <input
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="없으면 비워 둠"
        />
      </label>
      <div className="dialog-sub">자동 워크스페이스: URL 규칙 (긴 접두사 우선)</div>
      <div className="rules">
        {rules.map((rule, index) => (
          <div className="rule" key={index}>
            <input
              value={rule.prefix}
              placeholder="http://localhost:3000/"
              onChange={(event) => setRule(index, { prefix: event.target.value })}
            />
            <select value={rule.workspaceId} onChange={(event) => setRule(index, { workspaceId: event.target.value })}>
              <option value="" disabled>
                워크스페이스
              </option>
              {state.workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id} title={workspace.directory}>
                  {workspace.name}
                </option>
              ))}
            </select>
            <IconButton title="규칙 삭제" onClick={() => setRules((list) => list.filter((_, i) => i !== index))} icon={ICON.close} />
          </div>
        ))}
        <div className="row">
          <button type="button" onClick={() => setRules((list) => [...list, { prefix: "", workspaceId: "" }])}>
            + 규칙
          </button>
          {pageOrigin && (
            <button type="button" onClick={() => setRules((list) => [...list, { prefix: pageOrigin, workspaceId: "" }])}>
              + 이 사이트 ({pageOrigin})
            </button>
          )}
        </div>
        <div className="hint">규칙에 없는 file:// 페이지는 그 경로를 담은 워크스페이스로, 나머지는 웹 기본 워크스페이스(doc-ask-web)로 갑니다.</div>
      </div>
      <div className="dialog-sub">번역 (로컬 LLM, OpenAI 호환)</div>
      <label>
        Base URL
        <input value={llm.baseUrl} onChange={(event) => setLlmField({ baseUrl: event.target.value })} placeholder={DEFAULT_LLM.baseUrl} />
      </label>
      <label>
        모델
        <input value={llm.model} onChange={(event) => setLlmField({ model: event.target.value })} placeholder="비우면 서버의 첫 모델" />
      </label>
      <label>
        API 키
        <input type="password" value={llm.apiKey} onChange={(event) => setLlmField({ apiKey: event.target.value })} placeholder="없으면 비워 둠" />
      </label>
      <label>
        대상 언어
        <input value={llm.targetLang} onChange={(event) => setLlmField({ targetLang: event.target.value })} placeholder={DEFAULT_LLM.targetLang} />
      </label>
      <div className="row">
        <button type="button" onClick={testLlm}>
          연결 테스트
        </button>
        <button type="button" onClick={() => void chrome.tabs.create({ url: chrome.runtime.getURL("history.html") })}>
          번역 이력
        </button>
      </div>
      {llmTest && <div className="hint">{llmTest}</div>}
      <div className="hint">드래그 팝업의 번역 버튼, 또는 Alt+CapsLock(탭별 번역모드)으로 풀이합니다.</div>
      <div className="row">
        <span className="spacer" />
        <button type="button" onClick={onDone}>
          취소
        </button>
        <button type="submit" className="primary">
          저장
        </button>
      </div>
    </form>
    </div>
  );
}

/**
 * Until a first connection succeeds: the daemon refuses origins it does not know, so show this
 * extension's own origin and how to allow it.
 */
function OriginSetup({ origin }: { origin: string }) {
  const [copied, setCopied] = useState<string | null>(null);
  const commands = [
    "paseo daemon config get daemon.cors.allowedOrigins",
    `paseo daemon config set daemon.cors.allowedOrigins '[<기존 항목>, "${origin}"]'`,
    "paseo daemon reload",
  ].join("\n");
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => setCopied(text));
  return (
    <div className="setup">
      <div className="setup-title">데몬에 이 익스텐션 origin 등록 필요</div>
      <div>
        Paseo 데몬은 등록된 origin의 접속만 받습니다. 아래 origin을 데몬 설정 <code>daemon.cors.allowedOrigins</code>에
        추가하세요.
      </div>
      <div className="copy-row">
        <code>{origin}</code>
        <button type="button" onClick={() => copy(origin)}>
          {copied === origin ? "복사됨" : "복사"}
        </button>
      </div>
      <div>데몬 머신에서 (기존 항목은 첫 명령으로 확인해 함께 넣기):</div>
      <pre>{commands}</pre>
      <button type="button" onClick={() => copy(commands)}>
        {copied === commands ? "복사됨" : "명령 복사"}
      </button>
      <div className="hint">등록 후 아래 설정에서 데몬 주소·비밀번호를 저장하면 연결됩니다. 한 번 연결되면 이 안내는 사라집니다.</div>
    </div>
  );
}

const KIND_ICON: Record<string, string> = { 설명: "💡", 질문: "❓", 시각화: "📊", 주석: "✎", 지시: "✎" };

function noteTitle(note: Footnote): { kind: string; subject: string } {
  const titled = splitTitle(splitFollowUps(note.content)[0] ?? note.content);
  return titled ? { kind: titled.kind, subject: titled.subject } : { kind: "설명", subject: `각주 ${note.number}` };
}

/** Scroll offsets of the list and of each footnote's view, by page and footnote; memory only. */
const savedScroll = new Map<string, number>();
/** How long after a switch content drawn late (diagrams, frames) may still move the view back. */
const RESTORE_WINDOW_MS = 400;

/** Keeps a scrolled element's offset under `key` and puts it back whenever `key` (or `ready`) returns. */
function useRememberedScroll(key: string, ready: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const restoring = useRef(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !ready) return;
    const target = savedScroll.get(key) ?? 0;
    const apply = () => {
      element.scrollTop = target;
    };
    restoring.current = true;
    apply();
    const observer = new ResizeObserver(apply);
    for (const child of element.children) observer.observe(child);
    const timer = setTimeout(() => {
      restoring.current = false;
      observer.disconnect();
    }, RESTORE_WINDOW_MS);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      restoring.current = false;
    };
  }, [key, ready]);
  const onScroll = () => {
    if (!restoring.current && ref.current) savedScroll.set(key, ref.current.scrollTop);
  };
  return { ref, onScroll };
}

function NotesList({
  page,
  notes,
  openLabel,
  send,
  loading,
}: {
  page: string;
  notes: Footnote[];
  openLabel: string | undefined;
  send: Send;
  loading: boolean;
}) {
  const scroll = useRememberedScroll(`${page}\nlist`, !loading && notes.length > 0);
  if (loading) return <div className="list empty-list">각주를 불러오는 중…</div>;
  if (notes.length === 0) return <div className="list empty-list">이 페이지에 단 각주가 없습니다.</div>;
  const answers = notes.filter((note) => !note.meta.comment);
  // 지시 still to go come first; those already sent follow, muted, as in the plugin.
  const comments = notes
    .filter((note) => note.meta.comment)
    .sort((a, b) => Number(a.meta.sent ?? false) - Number(b.meta.sent ?? false));
  const item = (note: Footnote) => {
    const { kind, subject } = noteTitle(note);
    const sent = note.meta.comment === true && note.meta.sent === true;
    const passage = note.passage && note.passage !== subject.replace(/…$/, "") ? note.passage : null;
    const icon = sent ? "✓" : (KIND_ICON[kind] ?? "•");
    return (
      <div key={note.label} className={`item-row ${sent ? "sent" : ""}`}>
        {note.meta.comment && (
          // A 지시's mark switches whether it counts as sent; a sent one is struck through.
          <button
            className="kind kind-toggle"
            title={sent ? "보냄. 누르면 보내지 않은 것으로 표시" : "누르면 보낸 것으로 표시"}
            onClick={() => send({ type: "note.sent", label: note.label })}
          >
            {icon}
          </button>
        )}
        <button
          className={`item ${note.label === openLabel ? "open" : ""} ${sent ? "sent" : ""}`}
          onClick={() => (note.label === openLabel ? send({ type: "message.close" }) : send({ type: "note.open", label: note.label }))}
        >
          {!note.meta.comment && (
            <span className="kind" title={kind}>
              {icon}
            </span>
          )}
          <span className="text">
            <span className="subject">{subject}</span>
            {passage && <span className="passage">{passage}</span>}
          </span>
        </button>
        <NextQuestionToggle note={note} send={send} />
      </div>
    );
  };
  return (
    <div className="list" ref={scroll.ref} onScroll={scroll.onScroll}>
      {answers.map(item)}
      {comments.length > 0 && <div className="group">지시</div>}
      {comments.map(item)}
    </div>
  );
}

function MessageArea({ state, notes, send }: { state: PanelState; notes: Footnote[]; send: Send }) {
  const message = state.message;
  // Each footnote (질문, 지시, …) keeps its own position; a request not on one shares the page's.
  const scroll = useRememberedScroll(`${state.page?.url ?? ""}\nmessage\n${message?.note ?? ""}`, !!message);
  if (!message) return <div className="message empty">드래그해 묻거나, 위 목록에서 각주를 고르세요.</div>;
  const note = message.note ? notes.find((n) => n.label === message.note) : undefined;
  return (
    <div className="message" ref={scroll.ref} onScroll={scroll.onScroll}>
      {message.kind !== "note" && (
        <div className={`status ${message.kind}`}>
          {message.kind === "pending" && <span className="spinner" />}
          <span>{message.status}</span>
          {message.kind === "pending" && message.requestId && (
            <IconButton
              title="취소"
              onClick={() => send({ type: "request.cancel", requestId: message.requestId! })}
              icon={ICON.stop}
            />
          )}
          <IconButton title="닫기" onClick={() => send({ type: "message.close" })} icon={ICON.close} />
        </div>
      )}
      {message.kind === "pending" && note && <div className="request-title">{message.title}</div>}
      {note && message.kind !== "failed" ? (
        <>
          <NoteView note={note} send={send} asking={state.asking.filter((entry) => entry.label === note.label)} />
          {/* A follow-up being written shows below the footnote it will join, as in the plugin. */}
          {message.kind === "pending" && (
            <div className="unit">
              {message.answer ? <Markdown text={message.answer} /> : <div className="hint">답이 오면 각주 {note.number}에 이어 붙습니다.</div>}
            </div>
          )}
        </>
      ) : message.kind === "pending" ? (
        // A new question being answered is drawn as the card its footnote will become.
        <div className="unit">
          <div className="unit-title">{message.title.replace(/\s+/g, " ").trim()}</div>
          {message.answer && <Markdown text={message.answer} />}
        </div>
      ) : (
        <>
          {message.kind !== "note" && <div className="request-title">{message.title}</div>}
          {message.answer && <Markdown text={message.answer} />}
        </>
      )}
    </div>
  );
}

/** One footnote: its first answer and each follow-up as cards, then the follow-up box. */
function NoteView({ note, send, asking = [] }: { note: Footnote; send: Send; asking?: Asking[] }) {
  const units = splitFollowUps(note.content);
  const { kind, subject } = noteTitle(note);
  const [confirming, setConfirming] = useState(false);
  const [question, setQuestion] = useState("");
  const [picked, setPicked] = useState<{ text: string; top: number; range: Range } | null>(null);
  const container = useRef<HTMLDivElement>(null);
  // Passages asked about show highlighted from the moment they are asked, until the answer is in.
  const askingKey = asking.map((entry) => entry.text).join("\n\u0000");
  useEffect(() => {
    const root = container.current;
    if (!root || !askingKey) return;
    const ranges = askingKey.split("\n\u0000").flatMap((text) => findText(root, text) ?? []);
    CSS.highlights.set(ASKING, new Highlight(...ranges));
    return () => void CSS.highlights.delete(ASKING);
  }, [askingKey, note.content]);
  useEffect(() => {
    setConfirming(false);
    setPicked(null);
  }, [note.label]);
  // The 내용 입력 box takes focus, which clears the selection; the passage stays painted instead.
  useEffect(() => {
    if (!picked) return;
    CSS.highlights.set(PICKED, new Highlight(picked.range));
    return () => void CSS.highlights.delete(PICKED);
  }, [picked]);

  const ask = (selected: string, mode: AskMode, text?: string, whole = false, images: PastedImage[] = []) =>
    send({
      type: "note.ask",
      label: note.label,
      selected,
      mode,
      ...(text ? { question: text } : {}),
      whole,
      ...(images.length ? { images } : {}),
    });

  const onMouseUp = () => {
    setTimeout(() => {
      const selection = getSelection();
      const text = selection?.toString().trim() ?? "";
      if (!selection || !text || !container.current?.contains(selection.anchorNode)) return;
      const range = selection.getRangeAt(0).cloneRange();
      const rect = range.getBoundingClientRect();
      const box = container.current.getBoundingClientRect();
      setPicked({ text, top: rect.bottom - box.top + container.current.scrollTop + 6, range });
    }, 0);
  };

  return (
    <div className="note" ref={container} onMouseUp={onMouseUp}>
      <div className="note-head">
        <span className="kind">{KIND_ICON[kind] ?? "•"}</span>
        <ClampedTitle className="subject" text={`${kind}: ${subject}`} />
        {confirming ? (
          <>
            <button className="danger" onClick={() => send({ type: "note.delete", label: note.label })}>
              삭제
            </button>
            <button onClick={() => setConfirming(false)}>취소</button>
          </>
        ) : (
          <>
            <NextQuestionToggle note={note} send={send} />
            <IconButton title="각주 삭제" onClick={() => setConfirming(true)} icon={ICON.trash} />
          </>
        )}
      </div>
      {note.passage && <blockquote className="passage-quote">{note.passage}</blockquote>}
      {units.map((unit, index) => {
        const titled = splitTitle(unit);
        return (
          <div className="unit" key={index}>
            {index > 0 && titled && (
              <ClampedTitle className="unit-title" text={`${KIND_ICON[titled.kind] ?? "•"} ${titled.kind}: ${titled.subject}`} />
            )}
            <Markdown text={titled ? titled.body : unit} />
          </div>
        );
      })}
      {picked && (
        <PickedBox
          top={picked.top}
          text={picked.text}
          onClose={() => setPicked(null)}
          onAsk={(mode, text, images) => {
            ask(picked.text, mode, text, false, images);
            setPicked(null);
            getSelection()?.removeAllRanges();
          }}
        />
      )}
      <textarea
        ref={textareaKeysRef}
        className="follow-up"
        rows={2}
        value={question}
        placeholder="후속 질문 (Enter 보내기 · Shift+Enter 줄바꿈)"
        onChange={(event) => setQuestion(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          const text = question.trim();
          if (!text) return;
          ask(subject, "question", text, true);
          setQuestion("");
        }}
      />
    </div>
  );
}

/**
 * For a 지시 not yet sent: whether it goes out with the next question on the page (the plugin's
 * 지시 on an agent answer go with the next message the same way). Nothing for other footnotes.
 */
function NextQuestionToggle({ note, send }: { note: Footnote; send: Send }) {
  if (!note.meta.comment || !note.meta.anchor || note.meta.sent) return null;
  const excluded = note.meta.excluded ?? false;
  return (
    <span className={excluded ? "toggle" : "toggle on"}>
      <IconButton
        title={excluded ? "다음 질문에 포함 (지금: 제외)" : "다음 질문에서 제외 (지금: 포함)"}
        onClick={() => send({ type: "note.exclude", label: note.label })}
        icon={excluded ? ICON.ban : ICON.send}
      />
    </span>
  );
}

/** A title shown in two lines at most, with 더보기 when that cuts it, such as a long question. */
function ClampedTitle({ text, className }: { text: string; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => setExpanded(false), [text]);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || expanded) return;
    const check = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, expanded]);
  return (
    <div className={className}>
      <span ref={ref} className={expanded ? undefined : "clamp"}>
        {text}
      </span>
      {(overflows || expanded) && (
        <button type="button" className="more" onClick={() => setExpanded((open) => !open)}>
          {expanded ? "접기" : "더보기"}
        </button>
      )}
    </div>
  );
}

/** The highlight of passages asked about whose answers are being written (sidepanel.css). */
const ASKING = "doc-ask-asking";
/** The highlight of the passage the open 내용 입력 box is about (sidepanel.css). */
const PICKED = "doc-ask-picked";

/**
 * The first place `text` shows in the rendered footnote under `root`, ignoring whitespace (a
 * selection across blocks reads with line breaks the DOM does not hold). Null when not found.
 */
function findText(root: HTMLElement, text: string): Range | null {
  const needle = text.replace(/\s+/g, "");
  if (!needle) return null;
  let plain = "";
  const at: { node: Text; offset: number }[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    // The 내용 입력 box and the follow-up field are not the footnote.
    acceptNode: (node) =>
      node.parentElement?.closest(".picked, textarea") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const value = node.data;
    for (let i = 0; i < value.length; i++) {
      if (/\s/.test(value[i])) continue;
      plain += value[i];
      at.push({ node, offset: i });
    }
  }
  const start = plain.indexOf(needle);
  if (start === -1) return null;
  const first = at[start];
  const last = at[start + needle.length - 1];
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + 1);
  return range;
}

/** The 내용 입력 box for a passage selected in a footnote: 설명, 시각화, 질문. */
function PickedBox({
  top,
  text,
  onAsk,
  onClose,
}: {
  top: number;
  text: string;
  onAsk: (mode: AskMode, question: string | undefined, images: PastedImage[]) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => (input.current ? attachTextareaKeys(input.current) : undefined), []);
  const pasted = usePastedImages();
  const typed = value.trim() !== "" || pasted.attached.length > 0;
  // A press outside the box closes it, as on the page.
  const box = useRef<HTMLDivElement>(null);
  const closeOutside = useRef<(target: Node) => void>(() => undefined);
  closeOutside.current = (target) => {
    if (box.current?.contains(target)) return;
    if (!typed || confirm("입력한 내용을 버리고 닫을까요?")) onClose();
  };
  useEffect(() => {
    const onDown = (event: MouseEvent) => closeOutside.current(event.target as Node);
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, []);
  const submit = (mode: AskMode) => {
    if (pasted.reading) return;
    const question = value.trim();
    if (mode === "question" && !question) {
      input.current?.focus();
      return;
    }
    onAsk(mode, question || undefined, pasted.attached.map((entry) => entry.image));
  };
  return (
    <div className="picked" ref={box} style={{ top }} onMouseUp={(event) => event.stopPropagation()}>
      <div className="picked-text">{text.length > 80 ? `${text.slice(0, 80)}…` : text}</div>
      <textarea
        ref={input}
        rows={1}
        value={value}
        placeholder="내용 입력 · Enter 질문(비우면 설명) · Esc 닫기 · 이미지 붙여넣기"
        onChange={(event) => setValue(event.target.value)}
        onPaste={pasted.onPaste}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            if (!typed || confirm("입력한 내용을 버리고 닫을까요?")) onClose();
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            submit(value.trim() ? "question" : "term");
          }
        }}
      />
      <ImageStrip pasted={pasted} />
      {pasted.error && <div className="picked-error">{pasted.error}</div>}
      <div className="row">
        <IconButton title="설명" onClick={() => submit("term")} icon={ICON.term} />
        <IconButton title="시각화" onClick={() => submit("visual")} icon={ICON.visual} />
        <IconButton title="질문" onClick={() => submit("question")} icon={ICON.question} />
      </div>
    </div>
  );
}

/** Images pasted into a text field, read in the panel and sent with the request. */
function usePastedImages() {
  const [attached, setAttached] = useState<Attached[]>([]);
  const [reading, setReading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // Counts kept outside React so a paste of several images checks the limit against each other.
  const count = useRef(0);
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = pastedFiles(event.nativeEvent);
    if (files.length === 0) return;
    event.preventDefault();
    setError(null);
    for (const file of files) {
      const at = count.current++;
      setReading((n) => n + 1);
      void readPasted(file, at).then((result) => {
        setReading((n) => n - 1);
        if (typeof result === "string") {
          count.current--;
          setError(result);
        } else setAttached((list) => [...list, result]);
      });
    }
  };
  const remove = (entry: Attached) => {
    count.current--;
    setAttached((list) => list.filter((other) => other !== entry));
  };
  return { attached, reading: reading > 0, error, onPaste, remove };
}

/** The pasted images as thumbnails, each with a button that removes it. */
function ImageStrip({ pasted }: { pasted: ReturnType<typeof usePastedImages> }) {
  if (pasted.attached.length === 0) return null;
  return (
    <div className="images">
      {pasted.attached.map((entry, index) => (
        <div className="thumb" key={entry.url + index}>
          <img src={entry.url} alt={`첨부 이미지 ${index + 1}`} />
          <button type="button" title="이미지 삭제" onClick={() => pasted.remove(entry)}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

function Toast({ toast }: { toast: PanelState["toast"] }) {
  const [visible, setVisible] = useState<number | null>(null);
  useEffect(() => {
    if (!toast) return;
    setVisible(toast.id);
    const timer = setTimeout(() => setVisible(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);
  if (!toast || visible !== toast.id) return null;
  return <div className="toast">{toast.text}</div>;
}

/** A tool an explainer asked to use, waiting for the reader: 승인 (Alt+Y) or 거부 (Alt+N). */
function PermissionDialog({ state, send }: { state: PanelState; send: Send }) {
  const prompt = state.permissions[0];
  useEffect(() => {
    if (!prompt) return;
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "y" || key === "n") {
        event.preventDefault();
        send({ type: "permission", id: prompt.id, allow: key === "y" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prompt, send]);
  if (!prompt) return null;
  return (
    <div className="modal">
      <div className="dialog">
        <div className="dialog-title">권한 요청: {prompt.tool}</div>
        {prompt.title && <div className="dialog-sub">{prompt.title}</div>}
        <pre className="dialog-detail">{prompt.detail}</pre>
        <div className="row">
          <span className="spacer" />
          <button onClick={() => send({ type: "permission", id: prompt.id, allow: false })}>거부 (Alt+N)</button>
          <button className="primary" onClick={() => send({ type: "permission", id: prompt.id, allow: true })}>
            승인 (Alt+Y)
          </button>
        </div>
        {state.permissions.length > 1 && <div className="hint">대기 중 {state.permissions.length - 1}개 더</div>}
      </div>
    </div>
  );
}

const ICON = {
  send: '<path d="M22 2 11 13M22 2l-7 20-4-9-9-4z"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/>',
  eraser: '<path d="m7 21-4.3-4.3a1 1 0 0 1 0-1.4l10-10a1 1 0 0 1 1.4 0l5.6 5.6a1 1 0 0 1 0 1.4L13 19M22 21H7M5 11l9 9"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  term: '<path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/>',
  visual: '<rect x="3" y="3" width="7" height="7" rx="1"/><circle cx="17.5" cy="6.5" r="3.5"/><path d="M6.5 14 3 21h7z"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  question: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/>',
};

function IconButton({ title, onClick, icon, disabled }: { title: string; onClick: () => void; icon: string; disabled?: boolean }) {
  return (
    <button className="icon" title={title} onClick={onClick} disabled={disabled} type="button">
      <svg viewBox="0 0 24 24" dangerouslySetInnerHTML={{ __html: icon }} />
    </button>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(<App />);
