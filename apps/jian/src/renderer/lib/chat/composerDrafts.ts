import type { DraftAttachment } from './attachments';

interface StoredAttachment {
  id: string;
  name: string;
  type: string;
  lastModified: number;
  data: Blob;
}

interface StoredDraftFiles {
  key: string;
  files: StoredAttachment[];
}

const DATABASE_NAME = 'jian-local-composer-drafts';
const STORE_NAME = 'attachments';
const TEXT_PREFIX = 'jian-composer-draft:';

let database: Promise<IDBDatabase> | undefined;
const fileWrites = new Map<string, Promise<void>>();

export function readDraftText(key: string) {
  try {
    return window.localStorage.getItem(`${TEXT_PREFIX}${key}`) ?? undefined;
  } catch {
    return undefined;
  }
}

export function saveDraftText(key: string, text: string) {
  try {
    window.localStorage.setItem(`${TEXT_PREFIX}${key}`, text);
  } catch {
    // Keep editing available when local storage is unavailable or full.
  }
}

export async function readDraftFiles(key: string): Promise<DraftAttachment[]> {
  const stored = await readRecord(key);
  return (stored?.files ?? []).map(({ id, name, type, lastModified, data }) => ({
    id,
    file: new File([data], name, { type, lastModified }),
  }));
}

export function saveDraftFiles(key: string, files: DraftAttachment[]) {
  return queueFileWrite(key, async () => {
    const db = await openDatabase();
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);

    if (files.length) {
      const record: StoredDraftFiles = {
        key,
        files: files.map(({ id, file }) => ({
          id,
          name: file.name,
          type: file.type,
          lastModified: file.lastModified,
          data: file,
        })),
      };
      store.put(record);
    } else {
      store.delete(key);
    }

    await transactionDone(transaction);
  });
}

export function clearComposerDraft(key: string) {
  try {
    window.localStorage.removeItem(`${TEXT_PREFIX}${key}`);
  } catch {
    // Draft deletion must not interrupt an accepted conversation turn.
  }
  return saveDraftFiles(key, []);
}

function queueFileWrite(key: string, write: () => Promise<void>) {
  const previous = fileWrites.get(key) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(write);
  fileWrites.set(key, current);
  const cleanup = () => {
    if (fileWrites.get(key) === current) fileWrites.delete(key);
  };
  void current.then(cleanup, cleanup);
  return current;
}

function readRecord(key: string): Promise<StoredDraftFiles | undefined> {
  return openDatabase().then(
    (db) =>
      new Promise((resolve, reject) => {
        const request = db.transaction(STORE_NAME).objectStore(STORE_NAME).get(key);
        request.onsuccess = () => resolve(request.result as StoredDraftFiles | undefined);
        request.onerror = () => reject(request.error);
      }),
  );
}

function openDatabase() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore(STORE_NAME, { keyPath: 'key' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

function transactionDone(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
