import type { LongTermMemory, Note, NoteEmbeddingRecord, StoredVaultRecord } from '../types';

const DB_NAME = 'cove_notebook_db';
const DB_VERSION = 3;

const STORE_NOTES = 'notes';
const STORE_ATTACHMENTS = 'attachments';
const STORE_VAULT = 'vault';
const STORE_META = 'meta';
const STORE_EMBEDDINGS = 'embeddings';
const STORE_MEMORIES = 'memories';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NOTES)) {
        db.createObjectStore(STORE_NOTES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_ATTACHMENTS)) {
        db.createObjectStore(STORE_ATTACHMENTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_VAULT)) {
        db.createObjectStore(STORE_VAULT, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_EMBEDDINGS)) {
        db.createObjectStore(STORE_EMBEDDINGS, { keyPath: 'noteId' });
      }
      if (!db.objectStoreNames.contains(STORE_MEMORIES)) {
        db.createObjectStore(STORE_MEMORIES, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function getAllNotes(): Promise<Note[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_NOTES, 'readonly');
  const notes = await reqToPromise(tx.objectStore(STORE_NOTES).getAll());
  return (notes as Note[]).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function putNote(note: Note): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_NOTES, 'readwrite');
  tx.objectStore(STORE_NOTES).put(note);
  await txDone(tx);
}

export async function putNotesBulk(notes: Note[]): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_NOTES, 'readwrite');
  const store = tx.objectStore(STORE_NOTES);
  for (const n of notes) store.put(n);
  await txDone(tx);
}

export async function deleteNoteRecord(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_NOTES, 'readwrite');
  tx.objectStore(STORE_NOTES).delete(id);
  await txDone(tx);
}

export async function putAttachmentBlob(id: string, blob: Blob): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_ATTACHMENTS, 'readwrite');
  tx.objectStore(STORE_ATTACHMENTS).put({ id, blob });
  await txDone(tx);
}

export async function getAttachmentBlob(id: string): Promise<Blob | null> {
  const db = await openDb();
  const tx = db.transaction(STORE_ATTACHMENTS, 'readonly');
  const rec = (await reqToPromise(tx.objectStore(STORE_ATTACHMENTS).get(id))) as
    | { id: string; blob: Blob }
    | undefined;
  return rec?.blob ?? null;
}

export async function deleteAttachmentBlob(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_ATTACHMENTS, 'readwrite');
  tx.objectStore(STORE_ATTACHMENTS).delete(id);
  await txDone(tx);
}

export async function getVaultRecord(): Promise<StoredVaultRecord | null> {
  const db = await openDb();
  const tx = db.transaction(STORE_VAULT, 'readonly');
  const rec = (await reqToPromise(tx.objectStore(STORE_VAULT).get('primary'))) as
    | StoredVaultRecord
    | undefined;
  return rec ?? null;
}

export async function putVaultRecord(record: StoredVaultRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_VAULT, 'readwrite');
  tx.objectStore(STORE_VAULT).put(record);
  await txDone(tx);
}

export async function deleteVaultRecord(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_VAULT, 'readwrite');
  tx.objectStore(STORE_VAULT).delete('primary');
  await txDone(tx);
}

export async function getMeta<T>(key: string): Promise<T | null> {
  const db = await openDb();
  const tx = db.transaction(STORE_META, 'readonly');
  const rec = (await reqToPromise(tx.objectStore(STORE_META).get(key))) as
    | { key: string; value: T }
    | undefined;
  return rec ? rec.value : null;
}

export async function putMeta<T>(key: string, value: T): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_META, 'readwrite');
  tx.objectStore(STORE_META).put({ key, value });
  await txDone(tx);
}

export async function getAllEmbeddings(): Promise<NoteEmbeddingRecord[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_EMBEDDINGS, 'readonly');
  const rows = await reqToPromise(tx.objectStore(STORE_EMBEDDINGS).getAll());
  return (rows as NoteEmbeddingRecord[]) ?? [];
}

export async function putEmbeddingsBulk(records: NoteEmbeddingRecord[]): Promise<void> {
  if (records.length === 0) return;
  const db = await openDb();
  const tx = db.transaction(STORE_EMBEDDINGS, 'readwrite');
  const store = tx.objectStore(STORE_EMBEDDINGS);
  for (const rec of records) store.put(rec);
  await txDone(tx);
}

export async function deleteEmbeddingRecord(noteId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_EMBEDDINGS, 'readwrite');
  tx.objectStore(STORE_EMBEDDINGS).delete(noteId);
  await txDone(tx);
}

export async function getAllMemories(): Promise<LongTermMemory[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_MEMORIES, 'readonly');
  const rows = await reqToPromise(tx.objectStore(STORE_MEMORIES).getAll());
  return ((rows as LongTermMemory[]) ?? []).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  );
}

export async function putMemory(memory: LongTermMemory): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_MEMORIES, 'readwrite');
  tx.objectStore(STORE_MEMORIES).put(memory);
  await txDone(tx);
}

export async function deleteMemoryRecord(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_MEMORIES, 'readwrite');
  tx.objectStore(STORE_MEMORIES).delete(id);
  await txDone(tx);
}

export async function clearAllMemories(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_MEMORIES, 'readwrite');
  tx.objectStore(STORE_MEMORIES).clear();
  await txDone(tx);
}


