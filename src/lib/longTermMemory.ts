import {
  createId,
  MEMORY_CATEGORIES,
  type ChatMessage,
  type LongTermMemory,
  type MemoryCategory,
  type MemorySource,
} from '../types';
import {
  computeLocalVector,
  cosineSimilarity,
  normalizeForEmbedding,
} from './noteEmbeddings';
import { callNonStreaming, getFastCreds, type ActiveProviderCreds } from './aiProviderTransport';
import { extractJsonObject } from './aiProviderResponses';

const VALID_CATEGORIES = new Set<string>(MEMORY_CATEGORIES.map((c) => c.id));
const MAX_MEMORY_CHARS = 240;

export function sanitizeMemoryCategory(raw: unknown): MemoryCategory {
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (clean === 'like' || clean === 'love' || clean === 'likes' || clean === 'loves') {
      return 'favorite';
    }
    if (clean === 'pref' || clean === 'preferences' || clean === 'style') {
      return 'preference';
    }
    if (clean === 'question' || clean === 'frequent' || clean === 'habit') {
      return 'recurring';
    }
    if (clean === 'profile' || clean === 'bio' || clean === 'name') {
      return 'identity';
    }
    if (VALID_CATEGORIES.has(clean)) {
      return clean as MemoryCategory;
    }
  }
  return 'fact';
}

export function sanitizeMemoryContent(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_MEMORY_CHARS);
}

export function getMemoryCategoryLabel(category: MemoryCategory): string {
  return MEMORY_CATEGORIES.find((c) => c.id === category)?.label ?? 'Fact';
}

/**
 * Checks existing memories for a semantic or normalized duplicate.
 * Merges and increments hitCount when found, or creates a clean new memory record.
 */
export function mergeMemoryRecord(
  existing: LongTermMemory[],
  input: {
    category: MemoryCategory;
    content: string;
    source: MemorySource;
  }
): {
  record: LongTermMemory;
  isUpdate: boolean;
  previousMemory?: LongTermMemory;
} {
  const content = sanitizeMemoryContent(input.content);
  const norm = normalizeForEmbedding(content);
  const vector = computeLocalVector(content);
  const now = new Date().toISOString();

  let bestMatch: LongTermMemory | null = null;
  let bestSim = 0;

  for (const mem of existing) {
    const memNorm = normalizeForEmbedding(mem.content);
    if (memNorm && memNorm === norm) {
      bestMatch = mem;
      bestSim = 1;
      break;
    }
    const memVec = mem.vector?.length === vector.length ? mem.vector : computeLocalVector(mem.content);
    const sim = cosineSimilarity(vector, memVec);
    const threshold = mem.category === input.category ? 0.78 : 0.88;
    if (sim >= threshold && sim > bestSim) {
      bestSim = sim;
      bestMatch = mem;
    }
  }

  if (bestMatch) {
    const previousMemory: LongTermMemory = {
      ...bestMatch,
      vector: [...(bestMatch.vector ?? [])],
    };
    const nextCategory =
      input.source === 'explicit' ? input.category : bestMatch.category;
    const nextContent =
      input.source === 'explicit' || content.length >= bestMatch.content.length
        ? content
        : bestMatch.content;
    const nextVector =
      nextContent === bestMatch.content && bestMatch.vector?.length === vector.length
        ? bestMatch.vector
        : computeLocalVector(nextContent);
    const record: LongTermMemory = {
      ...bestMatch,
      category: nextCategory,
      content: nextContent,
      source: input.source === 'explicit' ? 'explicit' : bestMatch.source,
      vector: nextVector,
      hitCount: (bestMatch.hitCount ?? 1) + 1,
      updatedAt: now,
      lastUsedAt: now,
    };
    return { record, isUpdate: true, previousMemory };
  }

  const record: LongTermMemory = {
    id: createId('mem'),
    category: input.category,
    content,
    source: input.source,
    vector,
    hitCount: 1,
    createdAt: now,
    updatedAt: now,
    lastUsedAt: now,
  };
  return { record, isUpdate: false };
}

export function searchMemoriesLocal(
  memories: LongTermMemory[],
  query: string,
  limit = 10
): LongTermMemory[] {
  if (memories.length === 0) return [];
  const normQ = normalizeForEmbedding(query);
  if (!normQ) {
    return [...memories]
      .sort((a, b) => (b.hitCount - a.hitCount) || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit);
  }
  const qVec = computeLocalVector(query);
  const scored = memories.map((mem) => {
    const memNorm = normalizeForEmbedding(mem.content);
    const memVec = mem.vector?.length === qVec.length ? mem.vector : computeLocalVector(mem.content);
    let score = cosineSimilarity(qVec, memVec);
    if (memNorm.includes(normQ)) score += 0.55;
    if (mem.category === 'recurring') score += Math.min(0.12, (mem.hitCount - 1) * 0.03);
    return { mem, score };
  });
  return scored
    .filter((s) => s.score > 0.08)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.mem);
}

/**
 * Picks high-priority core identity/preferences plus semantically relevant long-term memories
 * so Z-Note stays personal across sessions without bloating the prompt.
 */
export function selectRelevantMemories(
  memories: LongTermMemory[],
  query: string,
  maxTotal = 16
): LongTermMemory[] {
  if (memories.length === 0) return [];
  const selected = new Map<string, LongTermMemory>();

  const core = memories
    .filter((m) => m.category === 'identity' || m.category === 'preference')
    .sort((a, b) => (b.hitCount - a.hitCount) || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 8);
  for (const m of core) selected.set(m.id, m);

  const remaining = memories.filter((m) => !selected.has(m.id));
  const qVec = query.trim() ? computeLocalVector(query) : null;

  const ranked = remaining
    .map((m) => {
      let score = Math.min(0.25, (m.hitCount - 1) * 0.06);
      if (m.category === 'recurring') score += 0.1;
      if (m.source === 'explicit') score += 0.08;
      if (qVec) {
        const memVec = m.vector?.length === qVec.length ? m.vector : computeLocalVector(m.content);
        score += cosineSimilarity(qVec, memVec);
      }
      const ageDays = Math.max(0, (Date.now() - new Date(m.updatedAt).getTime()) / 86400000);
      score += Math.max(0, 0.1 - ageDays * 0.002);
      return { m, score };
    })
    .sort((a, b) => b.score - a.score);

  for (const item of ranked) {
    if (selected.size >= maxTotal) break;
    selected.set(item.m.id, item.m);
  }
  return Array.from(selected.values());
}

export function formatMemoriesForPrompt(memories: LongTermMemory[]): string {
  if (memories.length === 0) return '';
  const groups = new Map<MemoryCategory, string[]>();
  for (const mem of memories) {
    const list = groups.get(mem.category) ?? [];
    list.push(
      mem.hitCount >= 2 ? `${mem.content} (seen ${mem.hitCount}×)` : mem.content
    );
    groups.set(mem.category, list);
  }
  const lines: string[] = [];
  for (const { id, label } of MEMORY_CATEGORIES) {
    const items = groups.get(id);
    if (!items || items.length === 0) continue;
    lines.push(`- **${label}**: ${items.join(' · ')}`);
  }
  return lines.join('\n');
}

const MEMORY_SIGNAL_REGEX =
  /\b(remember|save this|don't forget|dont forget|keep in mind|note that|my name|i am|i'm a|i work|i study|i live|i love|i like|i prefer|i hate|i dislike|favorite|favourite|always use|never use|my goal|working on|i usually|i tend to)\b|(افتكر|احفظ|تذكر|متنساش|ما تنساش|خلي بالك|اسمي|انا |أنا |بشتغل|شغال|بدرس|عايش|بحب|بفضل|بكره|مش بحب|مفضل|مفضله|مفضلة|دايما|دائماً|هدفي|عايز اتعلم|عايز أتعلم)/i;

/**
 * Fast zero-cost check deciding whether a chat turn carries a potential personal memory
 * or repeated question signal (prevents unnecessary background LLM calls on "hi"/"ok").
 */
export function hasMemorySignal(
  latestUserMessage: string,
  priorUserMessages: string[] = []
): boolean {
  const trimmed = latestUserMessage.trim();
  if (trimmed.length < 10) return false;
  if (MEMORY_SIGNAL_REGEX.test(trimmed)) return true;

  // Detect recurring questions/topics (same idea asked more than once)
  if (trimmed.length >= 16 && priorUserMessages.length > 0) {
    const qVec = computeLocalVector(trimmed);
    for (const prev of priorUserMessages.slice(-24)) {
      if (prev.trim().length < 14) continue;
      if (cosineSimilarity(qVec, computeLocalVector(prev)) >= 0.65) {
        return true;
      }
    }
  }
  return false;
}

export interface ExtractedMemoryCandidate {
  category: MemoryCategory;
  content: string;
}

/**
 * Extracts 0-3 crisp, durable, atomic long-term memories from a message slice
 * (used both on signal-gated turns and during 30-message session compaction).
 */
export async function extractMemoriesFromMessages(
  creds: ActiveProviderCreds,
  messages: ChatMessage[],
  existingMemories: LongTermMemory[],
  signal?: AbortSignal
): Promise<ExtractedMemoryCandidate[]> {
  const transcript = messages
    .filter((m) => !m.error && m.content.trim())
    .map((m) => `${m.role === 'user' ? 'Zidan' : 'Z-Note'}: ${m.content.slice(0, 500)}`)
    .join('\n');
  if (!transcript.trim()) return [];

  const existingPreview = existingMemories
    .slice(0, 25)
    .map((m) => `- [${m.category}] ${m.content}`)
    .join('\n');

  const raw = await callNonStreaming(
    getFastCreds(creds),
    [
      {
        role: 'system',
        content: `You are Z-Note's long-term memory extractor for Zidan. Extract ONLY durable, useful facts worth remembering across future sessions:
- identity: name, role, location, studies, background
- preference: response style, language, tools, workflows, formatting likes/dislikes
- favorite: things Zidan loves, enjoys, or dislikes (foods, hobbies, tech, music, topics)
- recurring: frequently asked questions, repeated topics, or habitual requests
- goal: active goals or long-term projects
- fact: explicit "remember this / save this" facts

Rules:
- Return ONLY JSON: {"memories":[{"category":"identity|preference|favorite|recurring|goal|fact","content":"concise 1-sentence fact"}]}
- Return {"memories":[]} if there is nothing durable or new (greetings, one-off trivia, generic answers).
- Max 3 items. Never fabricate. Keep proper nouns and terms accurate. Do not duplicate existing memories unless adding meaningfully new detail.`,
      },
      {
        role: 'user',
        content: `${existingPreview ? `Already saved:\n${existingPreview}\n\n` : ''}Conversation snippet:\n${transcript}`,
      },
    ],
    { jsonMode: true, signal }
  );

  const parsed = extractJsonObject(raw) as {
    memories?: Array<{ category?: unknown; content?: unknown }>;
  };

  const results: ExtractedMemoryCandidate[] = [];
  for (const item of parsed.memories ?? []) {
    const content = sanitizeMemoryContent(item?.content);
    if (!content || content.length < 6) continue;
    results.push({
      category: sanitizeMemoryCategory(item?.category),
      content,
    });
    if (results.length >= 3) break;
  }
  return results;
}
