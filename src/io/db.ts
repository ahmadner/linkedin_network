import type { AppState, StoredImage } from "./state";

const DB_NAME = "linkedin-network";
const DB_VERSION = 2;
const STATE = "state";
const IMAGES = "images";
const LEGACY_KEY = "current";
const PART_PREFIX = "part:";
export const STATE_PARTS = ["profile", "overrides", "dataset", "tracking", "log", "inbox", "opportunities", "ai", "content"] as const satisfies ReadonlyArray<keyof AppState>;

export type StatePart = (typeof STATE_PARTS)[number];
type StoreName = typeof STATE | typeof IMAGES;

let connection: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  connection ??= connect().catch((error: unknown) => {
    connection = null;
    throw error;
  });
  return connection;
}

function connect(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STATE)) db.createObjectStore(STATE);
      if (!db.objectStoreNames.contains(IMAGES)) db.createObjectStore(IMAGES);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = db.onversionchange = () => {
        db.close();
        connection = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("IndexedDB is not available"));
  });
}

function run<T>(name: StoreName, mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(name, mode);
        const request = action(tx.objectStore(name));
        tx.oncomplete = () => resolve(request ? request.result : (undefined as T));
        tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
        if (mode === "readwrite") tx.commit();
      }),
  );
}

export async function loadStoredState(): Promise<unknown> {
  const legacy = await run<unknown>(STATE, "readonly", (store) => store.get(LEGACY_KEY));
  if (legacy) await saveStoredParts(legacy as Partial<AppState>);
  const parts = await loadStoredParts(STATE_PARTS);
  return Object.keys(parts).length > 0 ? parts : undefined;
}

export async function loadStoredParts(parts: readonly StatePart[]): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  await run(STATE, "readonly", (store) => {
    for (const part of parts) {
      const request = store.get(`${PART_PREFIX}${part}`);
      request.onsuccess = () => {
        if (request.result !== undefined) out[part] = request.result;
      };
    }
  });
  return out;
}

export function saveStoredParts(parts: Partial<AppState>): Promise<void> {
  return run(STATE, "readwrite", (store) => {
    for (const part of STATE_PARTS) if (parts[part] !== undefined) store.put(parts[part], `${PART_PREFIX}${part}`);
    store.delete(LEGACY_KEY);
  });
}

export function requestPersistentStorage(): void {
  void navigator.storage?.persist?.().catch(() => false);
}

export function clearStoredState(): Promise<void> {
  return Promise.all([run(STATE, "readwrite", (store) => void store.clear()), clearImages()]).then(() => undefined);
}

export function getImageBlob(id: string): Promise<Blob | undefined> {
  return run<unknown>(IMAGES, "readonly", (store) => store.get(id)).then((v) => (v instanceof Blob ? v : undefined));
}

export function putImageBlob(id: string, blob: Blob): Promise<void> {
  return run(IMAGES, "readwrite", (store) => void store.put(blob, id));
}

export function deleteImageBlob(id: string): Promise<void> {
  return run(IMAGES, "readwrite", (store) => void store.delete(id));
}

export function clearImages(): Promise<void> {
  return run(IMAGES, "readwrite", (store) => void store.clear());
}

export async function readImages(ids: string[]): Promise<StoredImage[]> {
  const out: StoredImage[] = [];
  for (const id of ids) {
    const blob = await getImageBlob(id);
    if (blob) out.push({ id, type: blob.type || "image/png", bytes: new Uint8Array(await blob.arrayBuffer()) });
  }
  return out;
}

export function replaceImages(images: StoredImage[]): Promise<void> {
  const blobs = images.map((img) => [img.id, new Blob([img.bytes as Uint8Array<ArrayBuffer>], { type: img.type })] as const);
  return run(IMAGES, "readwrite", (store) => {
    store.clear();
    for (const [id, blob] of blobs) store.put(blob, id);
  });
}
