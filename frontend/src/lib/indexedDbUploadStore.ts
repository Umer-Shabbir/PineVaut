// The browser half of the offline upload queue: an `UploadQueueStore` over IndexedDB.
//
// IndexedDB rather than localStorage because these entries hold a real `File`. localStorage stores
// strings only, so the bytes would have to be base64'd into a ~5 MB budget — which is smaller than most
// of the files this app exists to store.
//
// Kept to the adapter alone. Every rule about ordering, retrying and whose entries may be drained lives
// in src/lib/offlineUploadQueue.ts, where it can be tested without a browser; this file has no logic
// worth testing and, being IndexedDB, could not be tested in jsdom anyway (it has no implementation).
import type { QueuedUpload, UploadQueueStore } from '@/lib/offlineUploadQueue';

const DB_NAME = 'pinevault';
const DB_VERSION = 1;
const STORE = 'queued-uploads';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open local storage.'));
  });
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(STORE, mode);
        const request = work(transaction.objectStore(STORE));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Local storage refused that.'));
        transaction.oncomplete = () => db.close();
      }),
  );
}

/**
 * Whether this browser can hold a queue at all. Callers check first and fall back to refusing the upload
 * with an explanation, rather than accepting a file they cannot keep — telling somebody their upload is
 * queued when it isn't would be worse than telling them to wait for a connection.
 */
export function offlineQueueAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

export const indexedDbUploadStore: UploadQueueStore = {
  all: () => run<QueuedUpload[]>('readonly', (store) => store.getAll() as IDBRequest<QueuedUpload[]>),
  put: (entry) => run('readwrite', (store) => store.put(entry)).then(() => undefined),
  remove: (id) => run('readwrite', (store) => store.delete(id)).then(() => undefined),
  clear: () => run('readwrite', (store) => store.clear()).then(() => undefined),
};
