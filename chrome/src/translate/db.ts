import type { TranslationRecord } from "./logic";

/** The 풀이 history, in the extension's IndexedDB (shared by the background and the history page). */

const NAME = "doc-ask-translate";
const STORE = "records";

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
      store.createIndex("url", "url");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      opening = null;
      reject(request.error);
    };
  });
  return opening;
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const request = work(db.transaction(STORE, mode).objectStore(STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Saves a record, replacing the one with its id; returns the id. */
export async function putRecord(record: TranslationRecord): Promise<number> {
  return (await run("readwrite", (store) => store.put(record))) as number;
}

export function recordsFor(url: string): Promise<TranslationRecord[]> {
  return run("readonly", (store) => store.index("url").getAll(url));
}

export function allRecords(): Promise<TranslationRecord[]> {
  return run("readonly", (store) => store.getAll());
}

export async function deleteRecord(id: number): Promise<void> {
  await run("readwrite", (store) => store.delete(id));
}
