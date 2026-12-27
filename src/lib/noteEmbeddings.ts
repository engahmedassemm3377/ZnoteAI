import type { Note, NoteEmbeddingRecord } from '../types';
import { getAllEmbeddings, putEmbeddingsBulk, deleteEmbeddingRecord } from './db';
import { getNotePlainText } from './markdown';
import type { ActiveProviderCreds } from './aiProviderTransport';

export const LOCAL_EMBED_MODEL = 'local-hash-v1';
export const GEMINI_EMBED_MODEL = 'gemini-embedding-2';
const LOCAL_DIMS = 256;
const GEMINI_BATCH_SIZE = 24;
const MAX_EMBED_CHARS = 3500;

export function normalizeForEmbedding(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // strip Arabic diacritics
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildNoteEmbeddingText(note: Note): string {
  const title = (note.title || '').trim();
  const labels = note.labels.length > 0 ? `Labels: ${note.labels.join(', ')}` : '';
  const body = getNotePlainText(note).replace(/\s+/g, ' ').trim();
  return [title, labels, body].filter(Boolean).join('\n').slice(0, MAX_EMBED_CHARS);
}

/**
 * Fast deterministic FNV-1a string hash for cache invalidation (sync, browser-safe).
 */
export function hashTextSync(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}_${input.length}`;
}

function hashFeature(token: string, seed = 0): number {
  let h = 2166136261 ^ seed;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function normalizeVector(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq);
  if (norm <= 1e-12) return vec;
  const out = new Array<number>(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

/**
 * Zero-cost bilingual (EN + AR) hashed word/prefix/char-trigram vector for instant
 * offline/non-Gemini semantic similarity scanning over thousands of notes.
 */
export function computeLocalVector(text: string): number[] {
  const norm = normalizeForEmbedding(text);
  const vec = new Array<number>(LOCAL_DIMS).fill(0);
  if (!norm) return vec;

  const tokens = norm.split(' ').filter((t) => t.length >= 2);
  const addFeature = (feature: string, weight: number) => {
    const h = hashFeature(feature, 17);
    const idx = h % LOCAL_DIMS;
    const sign = (hashFeature(feature, 53) & 1) === 0 ? 1 : -1;
    vec[idx] += sign * weight;
  };

  for (const tok of tokens.slice(0, 400)) {
    addFeature(`w:${tok}`, 2.4);
    if (tok.length >= 4) {
      addFeature(`p4:${tok.slice(0, 4)}`, 1.0);
    }
    if (tok.length >= 5) {
      addFeature(`p5:${tok.slice(0, 5)}`, 1.1);
    }
    // Strip common Arabic definite prefix "ال" for better recall
    if (tok.length >= 4 && tok.startsWith('ال')) {
      addFeature(`w:${tok.slice(2)}`, 1.8);
    }
    // Character trigrams capture spelling variants & morphology
    const padded = `^${tok}$`;
    for (let i = 0; i <= padded.length - 3; i++) {
      addFeature(`g:${padded.slice(i, i + 3)}`, 0.45);
    }
  }
  return normalizeVector(vec);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const av = a[i];
    const bv = b[i];
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom <= 1e-12 ? 0 : dot / denom;
}

function getPreferredEmbedModel(creds: ActiveProviderCreds | null): string {
  if (creds?.provider === 'google' && creds.apiKey.trim()) {
    return GEMINI_EMBED_MODEL;
  }
  return LOCAL_EMBED_MODEL;
}

// Circuit breaker if Gemini embedding endpoint isn't enabled or quota is temporarily exhausted
let geminiEmbedDisabledUntil = 0;

async function fetchGeminiEmbedding(
  apiKey: string,
  text: string,
  taskType: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY',
  signal?: AbortSignal
): Promise<number[]> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_EMBED_MODEL}:embedContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey.trim() },
    body: JSON.stringify({
      model: `models/${GEMINI_EMBED_MODEL}`,
      content: { parts: [{ text }] },
      taskType,
    }),
    signal,
  });
  if (!res.ok) {
    throw new Error(`Embedding request failed (${res.status})`);
  }
  const data = (await res.json()) as { embedding?: { values?: number[] } };
  const values = data.embedding?.values;
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('Empty embedding vector returned.');
  }
  return normalizeVector(values);
}

async function fetchGeminiEmbeddingsBatch(
  apiKey: string,
  texts: string[],
  signal?: AbortSignal
): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (texts.length === 1) {
    return [await fetchGeminiEmbedding(apiKey, texts[0], 'RETRIEVAL_DOCUMENT', signal)];
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_EMBED_MODEL}:batchEmbedContents`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey.trim() },
    body: JSON.stringify({
      requests: texts.map((text) => ({
        model: `models/${GEMINI_EMBED_MODEL}`,
        content: { parts: [{ text }] },
        taskType: 'RETRIEVAL_DOCUMENT',
      })),
    }),
    signal,
  });
  if (!res.ok) {
    throw new Error(`Batch embedding request failed (${res.status})`);
  }
  const data = (await res.json()) as {
    embeddings?: Array<{ values?: number[] }>;
  };
  const embeddings = data.embeddings;
  if (!Array.isArray(embeddings) || embeddings.length !== texts.length) {
    throw new Error('Mismatched batch embedding response.');
  }
  return embeddings.map((e) => normalizeVector(e.values ?? []));
}

export async function embedQueryVector(
  creds: ActiveProviderCreds | null,
  query: string,
  targetModel: string,
  signal?: AbortSignal
): Promise<{ model: string; vector: number[] }> {
  if (
    targetModel === GEMINI_EMBED_MODEL &&
    creds?.provider === 'google' &&
    creds.apiKey.trim() &&
    Date.now() >= geminiEmbedDisabledUntil
  ) {
    try {
      const vector = await fetchGeminiEmbedding(creds.apiKey, query, 'RETRIEVAL_QUERY', signal);
      return { model: GEMINI_EMBED_MODEL, vector };
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw err;
      geminiEmbedDisabledUntil = Date.now() + 2 * 60_000;
    }
  }
  return { model: LOCAL_EMBED_MODEL, vector: computeLocalVector(query) };
}

/**
 * Ensures every provided note has an up-to-date vector embedding saved in IndexedDB.
 * Only embeds new or content-changed notes (content-hash cache).
 * Automatically falls back to local hashed vectors if Gemini embeddings are unavailable.
 */
export async function syncNoteEmbeddings(
  notes: Note[],
  creds: ActiveProviderCreds | null,
  options: { maxBatchCalls?: number; signal?: AbortSignal } = {}
): Promise<{ records: Map<string, NoteEmbeddingRecord>; modelUsed: string }> {
  const { maxBatchCalls = 4, signal } = options;
  const activeNotes = notes.filter((n) => !n.isTrashed);
  const existingRows = await getAllEmbeddings().catch(() => [] as NoteEmbeddingRecord[]);
  const existingById = new Map(existingRows.map((r) => [r.noteId, r]));

  const desiredModel =
    Date.now() >= geminiEmbedDisabledUntil ? getPreferredEmbedModel(creds) : LOCAL_EMBED_MODEL;

  const staleNotes: Array<{ note: Note; text: string; hash: string }> = [];
  for (const note of activeNotes) {
    const text = buildNoteEmbeddingText(note);
    const hash = hashTextSync(text);
    const cached = existingById.get(note.id);
    if (!cached || cached.contentHash !== hash || cached.model !== desiredModel) {
      staleNotes.push({ note, text, hash });
    }
  }

  let modelUsed = desiredModel;
  const updates: NoteEmbeddingRecord[] = [];
  const now = new Date().toISOString();

  if (staleNotes.length > 0) {
    if (desiredModel === GEMINI_EMBED_MODEL && creds?.provider === 'google') {
      const toEmbed = staleNotes.slice(0, GEMINI_BATCH_SIZE * maxBatchCalls);
      try {
        for (let i = 0; i < toEmbed.length; i += GEMINI_BATCH_SIZE) {
          const batch = toEmbed.slice(i, i + GEMINI_BATCH_SIZE);
          const vectors = await fetchGeminiEmbeddingsBatch(
            creds.apiKey,
            batch.map((b) => b.text || 'Empty note'),
            signal
          );
          for (let j = 0; j < batch.length; j++) {
            const vec = vectors[j];
            if (!vec || vec.length === 0) continue;
            const rec: NoteEmbeddingRecord = {
              noteId: batch[j].note.id,
              contentHash: batch[j].hash,
              model: GEMINI_EMBED_MODEL,
              dims: vec.length,
              vector: vec,
              updatedAt: now,
            };
            updates.push(rec);
            existingById.set(rec.noteId, rec);
          }
        }
      } catch (err) {
        if ((err as Error).name === 'AbortError') throw err;
        // Fall back smoothly so large-notebook vector search never breaks
        geminiEmbedDisabledUntil = Date.now() + 2 * 60_000;
        modelUsed = LOCAL_EMBED_MODEL;
      }
    }

    if (modelUsed === LOCAL_EMBED_MODEL) {
      for (const item of staleNotes) {
        const cached = existingById.get(item.note.id);
        if (cached && cached.contentHash === item.hash && cached.model === LOCAL_EMBED_MODEL) {
          continue;
        }
        const vector = computeLocalVector(item.text);
        const rec: NoteEmbeddingRecord = {
          noteId: item.note.id,
          contentHash: item.hash,
          model: LOCAL_EMBED_MODEL,
          dims: vector.length,
          vector,
          updatedAt: now,
        };
        updates.push(rec);
        existingById.set(rec.noteId, rec);
      }
    }
  }

  if (updates.length > 0) {
    await putEmbeddingsBulk(updates).catch(() => {});
  }

  // If mixed models exist during a partial backfill, report the dominant matching model
  const activeWithModel = activeNotes.filter((n) => existingById.get(n.id)?.model === modelUsed);
  if (modelUsed === GEMINI_EMBED_MODEL && activeWithModel.length === 0 && activeNotes.length > 0) {
    modelUsed = LOCAL_EMBED_MODEL;
  }

  return { records: existingById, modelUsed };
}

export async function removeNoteEmbedding(noteId: string): Promise<void> {
  await deleteEmbeddingRecord(noteId).catch(() => {});
}

export interface VectorSearchHit {
  note: Note;
  vectorScore: number;
  model: string;
}

/**
 * Scans EVERY non-trashed note via cosine similarity over saved IndexedDB vectors.
 */
export async function searchNotesByVector(
  notes: Note[],
  query: string,
  creds: ActiveProviderCreds | null,
  options: { limit?: number; signal?: AbortSignal } = {}
): Promise<VectorSearchHit[]> {
  const { limit = 40, signal } = options;
  const activeNotes = notes.filter((n) => !n.isTrashed);
  if (!query.trim() || activeNotes.length === 0) return [];

  const { records, modelUsed } = await syncNoteEmbeddings(activeNotes, creds, { signal });
  const { model: queryModel, vector: queryVec } = await embedQueryVector(
    creds,
    query,
    modelUsed,
    signal
  );

  // If query fell back to local while stored docs used Gemini, recompute local vectors once
  const localFallbackQuery = queryModel === LOCAL_EMBED_MODEL ? queryVec : computeLocalVector(query);

  const hits: VectorSearchHit[] = [];
  for (const note of activeNotes) {
    const rec = records.get(note.id);
    if (rec && rec.model === queryModel && rec.dims === queryVec.length) {
      hits.push({
        note,
        vectorScore: cosineSimilarity(queryVec, rec.vector),
        model: queryModel,
      });
    } else {
      const localDoc = computeLocalVector(buildNoteEmbeddingText(note));
      hits.push({
        note,
        vectorScore: cosineSimilarity(localFallbackQuery, localDoc),
        model: LOCAL_EMBED_MODEL,
      });
    }
  }

  hits.sort((a, b) => b.vectorScore - a.vectorScore);
  return hits.slice(0, limit);
}
