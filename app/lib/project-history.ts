// IndexedDB avoids keeping all document versions in the small localStorage quota.
export type HistoryEntry = { id: string; title: string; idea: string; savedAt: string; kind: "project" | "checkpoint"; payload: unknown };
const databaseName = "fde-project-history";
async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("versions", { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function operation<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction("versions", mode);
      const request = action(transaction.objectStore("versions"));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}
export async function saveHistory(entry: HistoryEntry) { await operation("readwrite", (store) => store.put(entry)); }
export async function readHistory(): Promise<HistoryEntry[]> {
  const entries = await operation("readonly", (store) => store.getAll()) as HistoryEntry[];
  return entries.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}
export async function deleteHistory(id: string) { await operation("readwrite", (store) => store.delete(id)); }
