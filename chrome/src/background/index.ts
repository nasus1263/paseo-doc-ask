import { explainCancelRpc, resetRpc } from "../../../shared/explain";
import { findFoldersRpc, openInSystemRpc } from "../../../shared/links";
import { type PermissionPrompt, permissionPromptsStream, permissionRespondRpc } from "../../../shared/permission";
import { pageUrl, webWorkspaceRpc } from "../../../shared/web";
import { AUTO, type ContentEvent, type ContentRequest, type PanelRequest, type PanelState, type Workspace } from "../messages";
import { Daemon, message as describe } from "./daemon";
import { Pages } from "./pages";
import { handleTranslate, isTranslateRequest, type TranslateRequest } from "../translate/background";
import { chooseWorkspace, type UrlRule } from "./resolve";

/**
 * The extension's one connection to Paseo. It owns every page's footnotes, answers the content
 * scripts, and pushes the side panel's state to it.
 */

interface Settings {
  daemonUrl: string;
  password: string;
  /** A workspace id, or `AUTO`. */
  workspaceId: string;
  rules: UrlRule[];
  everConnected: boolean;
}

let settings: Settings = { daemonUrl: "", password: "", workspaceId: AUTO, rules: [], everConnected: false };
/** The plugin's web workspace, once opened: where 자동 sends pages no workspace fits. */
let webWorkspace: string | null = null;
let openingWebWorkspace: Promise<string> | null = null;
let workspaces: Workspace[] = [];
let permissions: PermissionPrompt[] = [];
let stopPermissions: (() => void) | null = null;
let toast: PanelState["toast"] = null;
/** The active tab's page, which the side panel follows. */
let active: { tabId: number; url: string; title: string } | null = null;
const panels = new Set<chrome.runtime.Port>();

const daemon = new Daemon(() => {
  if (daemon.status === "connected") void onConnected();
  else {
    stopPermissions?.();
    stopPermissions = null;
    permissions = [];
    updateBadge();
  }
  pushPanels();
});

const pages = new Pages({
  daemon,
  workspaceFor: (url) => workspaceFor(url),
  changed: (url, notesChanged, askingChanged) => {
    if (notesChanged) void sendNotes(url);
    if (askingChanged) void sendAsking(url);
    if (active?.url === url) pushPanels();
  },
  toast: (text) => {
    toast = { id: (toast?.id ?? 0) + 1, text };
    pushPanels();
  },
});

let connectedOnce: Promise<void> | null = null;

async function onConnected(): Promise<void> {
  if (connectedOnce) return connectedOnce;
  connectedOnce = (async () => {
    if (!settings.everConnected) await saveSettings({ everConnected: true });
    try {
      workspaces = await daemon.workspaces();
    } catch (cause) {
      console.error("[doc-ask] Could not list workspaces", cause);
    }
    stopPermissions?.();
    stopPermissions = daemon.subscribe<{ prompts: PermissionPrompt[] }>(permissionPromptsStream, {}, ({ prompts }) => {
      permissions = prompts;
      updateBadge();
      pushPanels();
    });
    pages.reloadAll();
    if (active) void pages.get(active.url).load();
    pushPanels();
  })().finally(() => {
    connectedOnce = null;
  });
  return connectedOnce;
}

function updateBadge(): void {
  void chrome.action.setBadgeText({ text: permissions.length > 0 ? "!" : "" });
  void chrome.action.setBadgeBackgroundColor({ color: "#d9534f" });
}

/** Web pages only: the extension leaves chrome://, the web store and the like alone. */
function webPage(url: string | undefined): string | null {
  if (!url || !/^(https?|file):/.test(url)) return null;
  return pageUrl(url);
}

// --- settings -------------------------------------------------------------------------------

async function loadSettings(): Promise<void> {
  const stored = (await chrome.storage.local.get(["daemonUrl", "password", "workspaceId", "rules", "everConnected"])) as Partial<Settings>;
  settings = {
    daemonUrl: stored.daemonUrl ?? "",
    password: stored.password ?? "",
    workspaceId: stored.workspaceId || AUTO,
    rules: stored.rules ?? [],
    everConnected: stored.everConnected ?? false,
  };
}

// --- workspace ------------------------------------------------------------------------------

/** Opens the plugin's web workspace once per worker; it is reused across restarts by its folder. */
function openWebWorkspace(): Promise<string> {
  if (webWorkspace) return Promise.resolve(webWorkspace);
  openingWebWorkspace ??= daemon
    .call<{ workspaceId: string }>(webWorkspaceRpc, {})
    .then(async ({ workspaceId }) => {
      webWorkspace = workspaceId;
      if (!workspaces.some((w) => w.id === workspaceId)) workspaces = await daemon.workspaces().catch(() => workspaces);
      pushPanels();
      return workspaceId;
    })
    .finally(() => {
      openingWebWorkspace = null;
    });
  return openingWebWorkspace;
}

async function workspaceFor(url: string): Promise<string | null> {
  if (settings.workspaceId !== AUTO) return settings.workspaceId;
  return chooseWorkspace(url, settings.rules, workspaces)?.id ?? openWebWorkspace();
}

const REASON = { rule: "URL 규칙", path: "파일 경로" } as const;

/** What 자동 picks for `url`, for the panel; the web workspace may not be open yet. */
function resolvedFor(url: string): PanelState["resolved"] {
  const name = (id: string | null) => workspaces.find((w) => w.id === id)?.name ?? id ?? "";
  if (settings.workspaceId !== AUTO) return { id: settings.workspaceId, name: name(settings.workspaceId), reason: "직접 선택" };
  const choice = chooseWorkspace(url, settings.rules, workspaces);
  if (choice) return { id: choice.id, name: name(choice.id), reason: REASON[choice.reason] };
  return { id: webWorkspace, name: webWorkspace ? name(webWorkspace) : "doc-ask-web", reason: "웹 기본 워크스페이스" };
}

async function saveSettings(change: Partial<Settings>): Promise<void> {
  settings = { ...settings, ...change };
  await chrome.storage.local.set(settings);
}

// --- side panel -----------------------------------------------------------------------------

function panelState(): PanelState {
  const page = active ? pages.get(active.url) : null;
  return {
    connection: { status: daemon.status, error: daemon.error },
    settings: { url: settings.daemonUrl, hasPassword: settings.password !== "" },
    origin: `chrome-extension://${chrome.runtime.id}`,
    everConnected: settings.everConnected,
    workspaces,
    workspaceId: settings.workspaceId,
    rules: settings.rules,
    resolved: active ? resolvedFor(active.url) : null,
    page: active ? { url: active.url, title: active.title } : null,
    notesText: page?.state.text ?? null,
    message: page?.state.message ?? null,
    asking: page?.state.asking ?? [],
    permissions,
    toast,
  };
}

function pushPanels(): void {
  if (panels.size === 0) return;
  const state = panelState();
  for (const port of panels) port.postMessage(state);
}

chrome.runtime.onConnect.addListener((port) => {
  if (!port.name.startsWith("panel:")) return;
  panels.add(port);
  port.onDisconnect.addListener(() => panels.delete(port));
  port.onMessage.addListener((request: PanelRequest) => void handlePanel(request));
  void refreshActive().then(pushPanels);
  port.postMessage(panelState());
});

async function handlePanel(request: PanelRequest): Promise<void> {
  const page = active ? pages.get(active.url) : null;
  switch (request.type) {
    case "settings.save":
      await saveSettings({ daemonUrl: request.url.trim(), ...(request.password !== null ? { password: request.password } : {}) });
      await daemon.connect(settings.daemonUrl, settings.password);
      return;
    case "workspaces.refresh":
      try {
        workspaces = await daemon.workspaces();
      } catch (cause) {
        console.error("[doc-ask] Could not list workspaces", cause);
      }
      pushPanels();
      return;
    case "workspace.select":
      await saveSettings({ workspaceId: request.id });
      pushPanels();
      return;
    case "rules.save":
      await saveSettings({ rules: request.rules.filter((rule) => rule.prefix.trim() && rule.workspaceId) });
      pushPanels();
      return;
    case "reset": {
      try {
        const workspaceId = active ? await workspaceFor(active.url) : settings.workspaceId !== AUTO ? settings.workspaceId : null;
        if (!workspaceId) return;
        const { retired } = await daemon.call<{ retired: number }>(resetRpc, { workspaceId });
        pages.notify(`컨텍스트를 지웠습니다 (해설 에이전트 ${retired}개 보관).`);
      } catch (cause) {
        pages.notify(`컨텍스트 지우기 실패: ${describe(cause)}`);
      }
      return;
    }
    case "note.open":
      if (!page || !active) return;
      page.openNote(request.label);
      void sendTab(active.tabId, { type: "reveal", label: request.label });
      return;
    case "note.ask":
      void page?.askNote(request.label, request.selected, request.mode, request.question, request.whole, request.images);
      return;
    case "note.delete":
      void page?.removeNote(request.label);
      return;
    case "note.exclude":
      void page?.toggleExcluded(request.label);
      return;
    case "note.sent":
      void page?.toggleSent(request.label);
      return;
    case "message.close":
      page?.closeMessage();
      return;
    case "request.cancel":
      try {
        const { canceled } = await daemon.call<{ canceled: boolean }>(explainCancelRpc, { requestId: request.requestId });
        if (!canceled) pages.notify("이미 끝난 질문입니다.");
      } catch (cause) {
        pages.notify(`질문을 취소하지 못했습니다: ${describe(cause)}`);
      }
      return;
    case "path.open":
      try {
        // A folder named from the home folder (`~/a`) is resolved by the daemon first.
        const [folder] = request.path.startsWith("~")
          ? (await daemon.call<{ results: Array<string | null> }>(findFoldersRpc, { bases: [], root: "", paths: [request.path] })).results
          : [null];
        const { opened } = await daemon.call<{ opened: boolean }>(openInSystemRpc, { path: folder ?? request.path });
        if (!opened) pages.notify(`존재하지 않거나 열 수 없는 경로입니다: ${request.path}`);
      } catch (cause) {
        pages.notify(`열지 못했습니다: ${describe(cause)}`);
      }
      return;
    case "permission":
      try {
        await daemon.call(permissionRespondRpc, { id: request.id, allow: request.allow });
      } catch (cause) {
        console.error("[doc-ask] Could not answer the permission", cause);
      }
      return;
  }
}

// --- content scripts ------------------------------------------------------------------------

async function sendTab(tabId: number, event: ContentEvent): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, event);
  } catch {
    // The tab has no content script, such as one opened before the extension loaded.
  }
}

/** Tells every tab showing `url` its footnotes. */
async function sendNotes(url: string): Promise<void> {
  const notes = pages.get(url).notes();
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id !== undefined && webPage(tab.url) === url) void sendTab(tab.id, { type: "notes", url, notes });
  }
}

/** Tells every tab showing `url` the passages being asked about. */
async function sendAsking(url: string): Promise<void> {
  const asking = pages.get(url).state.asking;
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id !== undefined && webPage(tab.url) === url) void sendTab(tab.id, { type: "asking", url, asking });
  }
}

/** Opens the side panel of `tabId`; only possible while a user gesture is in progress. */
function openPanel(tabId: number | undefined): void {
  if (tabId === undefined) return;
  chrome.sidePanel.open({ tabId }).catch((cause: unknown) => console.warn("[doc-ask] Could not open the side panel", cause));
}

chrome.runtime.onMessage.addListener((request: ContentRequest | TranslateRequest, sender, respond) => {
  const tabId = sender.tab?.id;
  if (isTranslateRequest(request)) return handleTranslate(request, tabId, respond);
  switch (request.type) {
    case "page.open": {
      const page = pages.get(request.url);
      void page.load().then(() => respond({ notes: page.notes(), asking: page.state.asking }));
      return true;
    }
    case "ask":
      openPanel(tabId);
      void pages.get(request.selection.url).askPage(request.selection, request.mode, request.question, request.images);
      return false;
    case "comment":
      void pages
        .get(request.selection.url)
        .addComment(request.selection, request.comment, request.excluded, request.images)
        .then((error) => respond({ error }));
      return true;
    case "note.open":
      openPanel(tabId);
      pages.get(request.url).openNote(request.label);
      return false;
    case "comment.edit":
      void pages
        .get(request.url)
        .editComment(request.label, request.comment, request.excluded, request.images)
        .then((error) => respond({ error }));
      return true;
    case "note.exclude":
      void pages.get(request.url).toggleExcluded(request.label);
      return false;
    case "note.delete":
      void pages.get(request.url).removeNote(request.label);
      return false;
  }
  return false;
});

// --- active tab -----------------------------------------------------------------------------

async function refreshActive(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const url = webPage(tab?.url);
  const next = tab?.id !== undefined && url ? { tabId: tab.id, url, title: tab.title ?? url } : null;
  const changed = next?.url !== active?.url || next?.tabId !== active?.tabId || next?.title !== active?.title;
  active = next;
  if (!changed) return;
  if (active && daemon.status === "connected") void pages.get(active.url).load();
  pushPanels();
}

chrome.tabs.onActivated.addListener(() => void refreshActive());
chrome.windows.onFocusChanged.addListener(() => void refreshActive());
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url) void sendTab(tabId, { type: "url.changed" });
  if (change.url || change.title || change.status === "complete") void refreshActive();
});

// --- start ----------------------------------------------------------------------------------

// The shortcut toggles the side panel of the focused window. `open` must run before any await,
// while the shortcut still counts as a user gesture.
chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== "toggle-panel" || tab?.windowId === undefined) return;
  const windowId = tab.windowId;
  const open = [...panels].some((port) => port.name === `panel:${windowId}`);
  const done = open ? chrome.sidePanel.close({ windowId }) : chrome.sidePanel.open({ windowId });
  done.catch((cause: unknown) => console.warn("[doc-ask] Could not toggle the side panel", cause));
});

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);

void (async () => {
  await loadSettings();
  await refreshActive();
  if (settings.daemonUrl) await daemon.connect(settings.daemonUrl, settings.password);
})();
