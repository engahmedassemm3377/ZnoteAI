import type { Note } from '../types';
import { callNonStreaming, getFastCreds, type ActiveProviderCreds } from './aiProviderTransport';
import { buildNoteIndex, buildNotesContext, type RetrievedNote, type RetrievalResult } from './aiNoteContext';
import { extractJsonObject } from './aiProviderResponses';
import { searchNotesByVector } from './noteEmbeddings';
import { getNotePlainText } from './markdown';

/**
 * Bilingual Unicode normalizer (English + Arabic diacritics / alef / taa marbuta / yaa).
 */
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'what', 'about', 'have',
  'your', 'you', 'are', 'was', 'were', 'can', 'could', 'would', 'should', 'into',
  'how', 'why', 'when', 'where', 'which', 'who', 'did', 'does', 'not', 'but',
  'all', 'any', 'some', 'my', 'me', 'in', 'on', 'at', 'to', 'of', 'is', 'it',
  'في', 'من', 'على', 'الى', 'إلى', 'عن', 'مع', 'هذا', 'هذه', 'اللي', 'التي',
  'الذي', 'هل', 'ما', 'ماذا', 'كيف', 'ليه', 'ايه', 'إيه', 'انا', 'أنا', 'انت',
]);

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // strip Arabic tashkeel
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeQuery(query: string): string[] {
  const norm = normalizeText(query);
  if (!norm) return [];
  const rawTokens = norm.split(' ').filter((t) => t.length >= 2);
  const filtered = rawTokens.filter((t) => !STOP_WORDS.has(t));
  return Array.from(new Set(filtered.length > 0 ? filtered : rawTokens)).slice(0, 14);
}

function scoreNoteLexically(
  note: Note,
  queryTokens: string[],
  fullQueryNorm: string
): number {
  const titleNorm = normalizeText(note.title || '');
  const labelsNorm = normalizeText(note.labels.join(' '));
  const bodyNorm = normalizeText(getNotePlainText(note).slice(0, 4000));

  let score = 0;

  // Phrase match bonus
  if (fullQueryNorm.length >= 4) {
    if (titleNorm.includes(fullQueryNorm)) score += 18;
    else if (bodyNorm.includes(fullQueryNorm)) score += 9;
  }

  for (const tok of queryTokens) {
    if (titleNorm.includes(tok)) {
      score += 7;
    } else if (labelsNorm.includes(tok)) {
      score += 5;
    } else if (bodyNorm.includes(tok)) {
      score += 3;
    } else if (tok.length >= 4) {
      // Prefix stem fallback for morphological variants (e.g. "planning" -> "plan", Arabic prefixes)
      const stem = tok.slice(0, Math.min(tok.length - 1, 5));
      if (titleNorm.includes(stem)) score += 3;
      else if (bodyNorm.includes(stem)) score += 1.2;
    }
  }

  // Mild structural signals
  if (note.isPinned) score += 0.6;
  const ageDays = Math.max(0, (Date.now() - new Date(note.updatedAt).getTime()) / 86400000);
  score += Math.max(0, 0.8 - ageDays * 0.02);

  return score;
}

export interface HybridSearchHit {
  note: Note;
  score: number;
  vectorScore: number;
  lexicalScore: number;
  reason: string;
}

/**
 * Full-notebook hybrid search using Reciprocal Rank Fusion (RRF) over:
 * 1) Saved IndexedDB vector embeddings (scans every note, catches conceptual/cross-lingual hits)
 * 2) Normalized bilingual EN/AR lexical scoring (catches exact phrases, tags, and prefixes)
 */
export async function hybridSearchNotes(
  notes: Note[],
  query: string,
  creds: ActiveProviderCreds | null,
  options: { limit?: number; signal?: AbortSignal } = {}
): Promise<HybridSearchHit[]> {
  const { limit = 40, signal } = options;
  const active = notes.filter((n) => !n.isTrashed);
  if (active.length === 0) return [];
  if (!query.trim()) {
    return [...active]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit)
      .map((note) => ({
        note,
        score: 0,
        vectorScore: 0,
        lexicalScore: 0,
        reason: 'Recent note',
      }));
  }

  const fullNorm = normalizeText(query);
  const tokens = tokenizeQuery(query);

  const lexicalList = active
    .map((note) => ({
      note,
      lexicalScore: tokens.length > 0 ? scoreNoteLexically(note, tokens, fullNorm) : 0,
    }))
    .sort((a, b) => b.lexicalScore - a.lexicalScore);

  let vectorHits: Array<{ note: Note; vectorScore: number; model: string }> = [];
  try {
    vectorHits = await searchNotesByVector(active, query, creds, {
      limit: Math.min(active.length, Math.max(limit * 2, 60)),
      signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    vectorHits = [];
  }

  const K = 40;
  const fused = new Map<string, HybridSearchHit>();
  const ensure = (note: Note): HybridSearchHit => {
    let entry = fused.get(note.id);
    if (!entry) {
      entry = { note, score: 0, vectorScore: 0, lexicalScore: 0, reason: 'Semantic match' };
      fused.set(note.id, entry);
    }
    return entry;
  };

  vectorHits.forEach((hit, rank) => {
    if (hit.vectorScore <= 0.05) return;
    const entry = ensure(hit.note);
    entry.vectorScore = hit.vectorScore;
    entry.score += (1.25 / (K + rank + 1)) + hit.vectorScore * 0.012;
    entry.reason =
      hit.model === 'local-hash-v1' ? 'Vector similarity match' : 'Semantic memory match';
  });

  lexicalList.forEach((item, rank) => {
    if (item.lexicalScore <= 0) return;
    const entry = ensure(item.note);
    entry.lexicalScore = item.lexicalScore;
    entry.score += 1.0 / (K + rank + 1);
    entry.reason =
      entry.vectorScore > 0.25 ? 'Strong semantic + keyword match' : 'Keyword match';
  });

  const ranked = Array.from(fused.values()).sort((a, b) => b.score - a.score);

  // Pad with most recent notes so caller always has a balanced context pool
  if (ranked.length < limit) {
    const seen = new Set(ranked.map((r) => r.note.id));
    const recent = [...active].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    for (const note of recent) {
      if (ranked.length >= limit) break;
      if (!seen.has(note.id)) {
        seen.add(note.id);
        ranked.push({ note, score: 0, vectorScore: 0, lexicalScore: 0, reason: 'Recent note' });
      }
    }
  }

  return ranked.slice(0, limit);
}

/**
 * Selects a balanced candidate pool for AI semantic reranking across the full notebook.
 */
async function buildSemanticCandidatePool(
  notes: Note[],
  query: string,
  creds: ActiveProviderCreds | null,
  maxPool = 40,
  signal?: AbortSignal
): Promise<HybridSearchHit[]> {
  return hybridSearchNotes(notes, query, creds, { limit: maxPool, signal });
}

/**
 * Shared AI semantic ranker supporting English, Arabic, synonyms, and indirect concepts.
 */
type SemanticRankRequest = {
  creds: ActiveProviderCreds;
  query: string;
  candidates: Note[];
  maxMatches?: number;
  signal?: AbortSignal;
};

async function rankNotesSemantically({
  creds,
  query,
  candidates,
  maxMatches = 10,
  signal,
}: SemanticRankRequest): Promise<Array<{ noteId: string; reason: string }>> {
  if (!query.trim() || candidates.length === 0) return [];
  const compact = candidates
    .map((n) => {
      const snippet = getNotePlainText(n).slice(0, 420).replace(/\s+/g, ' ').trim();
      return `[${n.id}] ${n.title || 'Untitled'} (${n.labels.join(', ') || 'no labels'} | ${n.updatedAt.slice(0, 10)}): ${snippet}`;
    })
    .join('\n');

  const raw = await callNonStreaming(
    getFastCreds(creds),
    [
      {
        role: 'system',
        content: `You are Z-Note's semantic retrieval engine. Understand intent, topics, synonyms, indirect concepts, and cross-lingual matches (English <-> Arabic). Rank notes most relevant to the user's query or question (even if exact words don't match). Return ONLY valid JSON: {"matches":[{"noteId":"...","reason":"short 4-9 word match hint"}]}. Include up to ${maxMatches} genuinely relevant matches; return an empty array if nothing relates.`,
      },
      { role: 'user', content: `Query: ${query}\n\nNotes:\n${compact}` },
    ],
    { jsonMode: true, signal }
  );

  const parsed = extractJsonObject(raw) as {
    matches?: Array<{ noteId?: string; reason?: string }>;
  };
  const validIds = new Set(candidates.map((n) => n.id));
  const dedup = new Set<string>();
  const results: Array<{ noteId: string; reason: string }> = [];
  for (const m of parsed.matches ?? []) {
    if (!m.noteId || !validIds.has(m.noteId) || dedup.has(m.noteId)) continue;
    dedup.add(m.noteId);
    results.push({
      noteId: m.noteId,
      reason: m.reason?.trim() || 'Semantic topic match',
    });
    if (results.length >= maxMatches) break;
  }
  return results;
}

/**
 * Two-stage automatic RAG retrieval for Z-Note Chat.
 * 1) Fast local hybrid scoring (EN/AR normalized) narrows candidates.
 * 2) BYOK semantic reranking promotes conceptual & synonym matches when needed.
 * Returns full excerpts for top matches + compact title index for all remaining notes.
 */
export async function retrieveRelevantNotes(
  creds: ActiveProviderCreds,
  query: string,
  eligibleNotes: Note[],
  options: { maxTopNotes?: number; maxContextChars?: number; signal?: AbortSignal } = {}
): Promise<RetrievalResult> {
  const { maxTopNotes = 8, maxContextChars = 14000, signal } = options;

  if (eligibleNotes.length === 0) {
    return {
      topNotes: [],
      notesContext: '',
      noteIndex: '',
      usedSemanticRerank: false,
    };
  }

  // Small notebook fast-path: include everything directly with zero extra latency
  if (eligibleNotes.length <= 6) {
    const topNotes = eligibleNotes.map((note) => ({
      note,
      score: 1,
      reason: 'Included in full context',
    }));
    return {
      topNotes,
      notesContext: buildNotesContext(eligibleNotes, maxContextChars),
      noteIndex: '',
      usedSemanticRerank: false,
    };
  }

  // Fast-path greetings / identity questions so "hi" responds immediately without a rerank round-trip
  const normQ = normalizeText(query);
  const isGreetingOrIdentity =
    /^(hi|hello|hey|yo|sup|good morning|good evening|good afternoon|thanks|thank you|ok|okay|who are you|what is your name|مرحبا|اهلا|أهلا|هلا|سلام|السلام عليكم|ازيك|إزيك|عامل ايه|شكرا|من انت|مين انت)[!.؟?]*$/.test(
      normQ
    );
  if (isGreetingOrIdentity) {
    const recent = [...eligibleNotes]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 4);
    const recentIds = new Set(recent.map((n) => n.id));
    return {
      topNotes: recent.map((note) => ({ note, score: 0.5, reason: 'Recent context' })),
      notesContext: buildNotesContext(recent, 4000),
      noteIndex: buildNoteIndex(eligibleNotes.filter((n) => !recentIds.has(n.id)), 1400),
      usedSemanticRerank: false,
    };
  }

  const pool = await buildSemanticCandidatePool(eligibleNotes, query, creds, 40, signal);
  const noteById = new Map(eligibleNotes.map((n) => [n.id, n]));
  let selected: RetrievedNote[] = [];
  let usedSemanticRerank = false;

  // Enforce a 6s timeout on the semantic reranker so chat never stalls waiting for ranking
  const timeoutController = new AbortController();
  const timeoutId = globalThis.setTimeout(() => timeoutController.abort(), 6000);
  const onParentAbort = () => timeoutController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const ranked = await rankNotesSemantically({
      creds,
      query,
      candidates: pool.map((entry) => entry.note),
      maxMatches: maxTopNotes,
      signal: timeoutController.signal,
    });
    usedSemanticRerank = true;
    selected = ranked
      .map((r, idx) => {
        const note = noteById.get(r.noteId);
        return note ? { note, score: maxTopNotes - idx + 10, reason: r.reason } : null;
      })
      .filter((x): x is RetrievedNote => x !== null);
  } catch (err) {
    if (signal?.aborted) throw err;
    // Timeout or malformed JSON: fall back immediately to local vector + lexical ranking
  } finally {
    globalThis.clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onParentAbort);
  }

  // Blend in top vector + lexical matches if semantic ranker returned few/no hits
  const selectedIds = new Set(selected.map((s) => s.note.id));
  if (selected.length < Math.min(4, maxTopNotes)) {
    for (const item of pool) {
      if (selected.length >= Math.min(maxTopNotes, 6)) break;
      if (!selectedIds.has(item.note.id) && (item.lexicalScore > 0 || item.vectorScore > 0.18)) {
        selectedIds.add(item.note.id);
        selected.push({
          note: item.note,
          score: item.score,
          reason: item.reason,
        });
      }
    }
  }
  // If still empty (e.g. broad question like "summarize my recent notes"), include most recent notes
  if (selected.length === 0) {
    const recent = [...eligibleNotes]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, Math.min(maxTopNotes, 6));
    for (const note of recent) {
      selectedIds.add(note.id);
      selected.push({ note, score: 0.5, reason: 'Recent note' });
    }
  }

  const remaining = eligibleNotes.filter((n) => !selectedIds.has(n.id));

  return {
    topNotes: selected,
    notesContext: buildNotesContext(selected.map((s) => s.note), maxContextChars),
    noteIndex: buildNoteIndex(remaining, 1800),
    usedSemanticRerank,
  };
}

export async function semanticSearchNotes(
  creds: ActiveProviderCreds,
  query: string,
  notes: Note[]
): Promise<Array<{ noteId: string; reason: string }>> {
  const active = notes.filter((n) => !n.isTrashed);
  if (!query.trim() || active.length === 0) return [];
  const pool = await buildSemanticCandidatePool(active, query, creds, 50);
  try {
    const reranked = await rankNotesSemantically({
      creds,
      query,
      candidates: pool.map((entry) => entry.note),
      maxMatches: 12,
    });
    if (reranked.length > 0) return reranked;
  } catch {
    // Fall back to saved vector + bilingual lexical matches
  }
  return pool
    .filter((p) => p.lexicalScore > 0 || p.vectorScore > 0.2)
    .slice(0, 12)
    .map((p) => ({
      noteId: p.note.id,
      reason: p.reason,
    }));
}
