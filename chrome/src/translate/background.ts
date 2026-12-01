import { deleteRecord, putRecord, recordsFor } from "./db";
import { explain, loadLlmSettings } from "./llm";
import type { TranslationRecord } from "./logic";

/**
 * The background side of 풀이: calls the local LLM, keeps the history, and holds which tabs are
 * in 번역모드 (per tab, inherited by tabs they open, forgotten when the browser closes).
 */

/** What the content script knows about a passage when it asks. */
export type TranslateInput = Omit<TranslationRecord, "id" | "sourceLang" | "targetLang" | "result" | "model" | "createdAt">;

export type TranslateRequest =
  /** `redo`: the id of a record to ask again and overwrite; otherwise a stored one is reused. */
  | { type: "tr.explain"; input: TranslateInput; redo?: number }
  | { type: "tr.list"; url: string }
  | { type: "tr.delete"; id: number }
  | { type: "tr.mode" }
  | { type: "tr.mode.toggle" };

export type TranslateResponse = { record: TranslationRecord } | { error: string };

const MODE_KEY = "trTabs";

async function modeTabs(): Promise<number[]> {
  return ((await chrome.storage.session.get(MODE_KEY))[MODE_KEY] as number[] | undefined) ?? [];
}

async function setMode(tabId: number, on: boolean): Promise<void> {
  const tabs = (await modeTabs()).filter((id) => id !== tabId);
  await chrome.storage.session.set({ [MODE_KEY]: on ? [...tabs, tabId] : tabs });
  showBadge(tabId, on);
}

function showBadge(tabId: number, on: boolean): void {
  void chrome.action.setBadgeText({ tabId, text: on ? "訳" : "" }).catch(() => undefined);
  if (on) void chrome.action.setBadgeBackgroundColor({ tabId, color: "#2f6fe0" }).catch(() => undefined);
}

async function runExplain(input: TranslateInput, redo?: number): Promise<TranslateResponse> {
  try {
    const stored = await recordsFor(input.url);
    if (redo === undefined) {
      const same = stored.find((record) => record.selected === input.selected && record.from === input.from);
      if (same) return { record: same };
    }
    const settings = await loadLlmSettings();
    const { result, model } = await explain(settings, input.selected, input.context);
    const record: TranslationRecord = {
      ...input,
      ...(redo !== undefined ? { id: redo } : {}),
      sourceLang: result.source_lang,
      targetLang: settings.targetLang,
      result,
      model,
      createdAt: Date.now(),
    };
    record.id = await putRecord(record);
    return { record };
  } catch (cause) {
    const text = cause instanceof Error ? cause.message : String(cause);
    return { error: /Failed to fetch/i.test(text) ? `LLM 서버에 연결하지 못했습니다 (${text}). 설정의 주소와 권한을 확인하세요.` : text };
  }
}

/** Handles a content request; returns true when it answers asynchronously. */
export function handleTranslate(request: TranslateRequest, tabId: number | undefined, respond: (value: unknown) => void): boolean {
  switch (request.type) {
    case "tr.explain":
      void runExplain(request.input, request.redo).then(respond);
      return true;
    case "tr.list":
      void recordsFor(request.url).then(respond, () => respond([]));
      return true;
    case "tr.delete":
      void deleteRecord(request.id).then(() => respond(true));
      return true;
    case "tr.mode":
      void modeTabs().then((tabs) => {
        const on = tabId !== undefined && tabs.includes(tabId);
        if (tabId !== undefined) showBadge(tabId, on);
        respond({ on });
      });
      return true;
    case "tr.mode.toggle":
      if (tabId === undefined) return false;
      void modeTabs().then(async (tabs) => {
        const on = !tabs.includes(tabId);
        await setMode(tabId, on);
        respond({ on });
      });
      return true;
  }
  return false;
}

export function isTranslateRequest(request: { type?: unknown }): request is TranslateRequest {
  return typeof request.type === "string" && request.type.startsWith("tr.");
}

// A tab in 번역모드 passes it on to the tabs it opens.
chrome.tabs.onCreated.addListener((tab) => {
  if (tab.id === undefined || tab.openerTabId === undefined) return;
  const id = tab.id;
  const opener = tab.openerTabId;
  void modeTabs().then((tabs) => {
    if (tabs.includes(opener)) void setMode(id, true);
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void modeTabs().then(async (tabs) => {
    if (tabs.includes(tabId)) await chrome.storage.session.set({ [MODE_KEY]: tabs.filter((id) => id !== tabId) });
  });
});
