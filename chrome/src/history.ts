import { allRecords, deleteRecord, putRecord } from "./translate/db";
import type { TranslationRecord } from "./translate/logic";

/** The 번역 이력 page: every 풀이, grouped by page, newest first; search, delete, export, import. */

const list = document.getElementById("list") as HTMLElement;
const search = document.getElementById("search") as HTMLInputElement;
const count = document.getElementById("count") as HTMLElement;
const TRASH = '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>';
let records: TranslationRecord[] = [];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function matches(record: TranslationRecord, query: string): boolean {
  if (!query) return true;
  const { result } = record;
  const haystack = [record.selected, record.title, record.url, result.meaning, result.in_context ?? "", ...result.words.map((w) => `${w.word} ${w.meaning}`)];
  return haystack.join("\n").toLowerCase().includes(query);
}

function render(): void {
  const query = search.value.trim().toLowerCase();
  count.textContent = records.length ? `${records.length}건` : "";
  const pages = new Map<string, TranslationRecord[]>();
  for (const record of [...records].sort((a, b) => b.createdAt - a.createdAt)) {
    if (!matches(record, query)) continue;
    pages.set(record.url, [...(pages.get(record.url) ?? []), record]);
  }
  if (pages.size === 0) {
    list.replaceChildren(el("div", "empty", records.length ? "검색 결과가 없습니다." : "아직 번역 이력이 없습니다."));
    return;
  }
  list.replaceChildren(
    ...[...pages].map(([url, items]) => {
      const section = el("section", "page");
      const head = el("div", "page-head");
      const titles = el("div", "titles");
      const link = el("a", "", items[0].title || url);
      link.href = url;
      link.target = "_blank";
      const address = el("div", "url", url);
      address.title = url;
      titles.append(link);
      if (items[0].title) titles.append(address);
      head.append(titles, el("span", "badge", `${items.length}`));
      section.append(head);
      for (const record of items) {
        const item = el("div", "item");
        const text = el("div", "text");
        text.append(el("div", "selected", record.selected), el("div", "meaning", record.result.meaning));
        if (record.result.in_context) text.append(el("div", "context", record.result.in_context));
        const meta = el("div", "meta");
        meta.append(
          el("span", "", new Date(record.createdAt).toLocaleString()),
          el("span", "chip", `${record.sourceLang || "?"} → ${record.targetLang}`),
          el("span", "chip", record.trigger === "mode" ? "번역모드" : "버튼"),
          el("span", "chip", record.model),
        );
        text.append(meta);
        const remove = el("button", "remove");
        remove.title = "삭제";
        remove.innerHTML = TRASH;
        remove.addEventListener("click", async () => {
          if (record.id === undefined) return;
          await deleteRecord(record.id);
          records = records.filter((r) => r !== record);
          render();
        });
        item.append(text, remove);
        section.append(item);
      }
      return section;
    }),
  );
}

async function reload(): Promise<void> {
  records = await allRecords();
  render();
}

search.addEventListener("input", render);

document.getElementById("export")!.addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(records, null, 2)], { type: "application/json" });
  const link = el("a");
  link.href = URL.createObjectURL(blob);
  link.download = `doc-ask-translations-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
});

const file = document.getElementById("file") as HTMLInputElement;
document.getElementById("import")!.addEventListener("click", () => file.click());
file.addEventListener("change", async () => {
  const chosen = file.files?.[0];
  file.value = "";
  if (!chosen) return;
  try {
    const data = JSON.parse(await chosen.text()) as TranslationRecord[];
    if (!Array.isArray(data)) throw new Error("배열이 아닙니다.");
    // Imported records get new ids, so they never overwrite existing ones.
    for (const { id: _, ...record } of data) {
      if (typeof record.url === "string" && typeof record.selected === "string" && record.result?.meaning) await putRecord(record);
    }
    await reload();
  } catch (cause) {
    alert(`가져오기 실패: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
});

void reload();
