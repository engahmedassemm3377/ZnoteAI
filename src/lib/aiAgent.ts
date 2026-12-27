import {
  AI_PROVIDERS,
  createId,
  isSafeUrl,
  NOTE_COLORS,
  NOTE_TEXT_COLORS,
  normalizeTextColorId,
  type ChatActionRecord,
  type ChecklistItem,
  type LongTermMemory,
  type Note,
  type NoteColor,
  type NoteTextColor,
  type WebCitation,
  type WebImageCandidate,
} from '../types';
import { hybridSearchNotes } from './aiNoteRetrieval';
import {
  getMemoryCategoryLabel,
  sanitizeMemoryCategory,
  sanitizeMemoryContent,
  searchMemoriesLocal,
} from './longTermMemory';
import { extractJsonObject } from './aiProviderResponses';
import {
  callNonStreaming,
  getFastCreds,
  type ActiveProviderCreds,
  type ProviderMessage,
} from './aiProviderTransport';
import { getNotePlainText } from './markdown';
import { searchWebImages } from './webImageSearch';

const MAX_AGENT_STEPS = 5;
const VALID_COLOR_IDS = new Set<string>(NOTE_COLORS.map((c) => c.id));
const COLOR_LIST_STR = NOTE_COLORS.map((c) => c.id).join(', ');
const TEXT_COLOR_LIST_STR = NOTE_TEXT_COLORS.map((c) => c.id).join(', ');

interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

const AGENT_TOOLS: ToolDefinition[] = [
  {
    name: 'search_notes',
    description:
      'Search across the entire notebook using saved vector embeddings and keyword fusion to find older, forgotten, or conceptually related notes.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Concept, topic, or keywords to search for.' },
        limit: { type: 'number', description: 'Max notes to return (1-12, default 6).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_note',
    description: 'Read the full text or checklist items of a specific note by its ID.',
    parameters: {
      type: 'object',
      properties: {
        noteId: { type: 'string', description: 'The exact ID of the note.' },
      },
      required: ['noteId'],
    },
  },
  {
    name: 'create_note',
    description:
      'Create and immediately save a new Markdown or checklist note in Z-Notes. Use whenever the user asks to make/save/write a new note.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Clear, concise title for the new note.' },
        content: {
          type: 'string',
          description: 'Full Markdown body of the note (headings, bullets, links). Omit if isChecklist is true and checklistItems is provided.',
        },
        isChecklist: { type: 'boolean', description: 'Set true for a checklist/todo note.' },
        checklistItems: {
          type: 'array',
          items: { type: 'string' },
          description: 'Checklist item texts when isChecklist is true.',
        },
        labels: {
          type: 'array',
          items: { type: 'string' },
          description: 'Short category labels (1-3 labels, reuse existing ones when fitting).',
        },
        color: {
          type: 'string',
          description: `Card tint color strictly from: ${COLOR_LIST_STR}.`,
        },
        isPinned: { type: 'boolean', description: 'Pin the new note to the top.' },
      },
      required: ['title'],
    },
  },
  {
    name: 'update_note',
    description:
      'Immediately modify an existing note (append, prepend, or replace body, rename title, or add/toggle checklist items). Always supports Undo.',
    parameters: {
      type: 'object',
      properties: {
        noteId: { type: 'string', description: 'The exact ID of the existing note to edit.' },
        mode: {
          type: 'string',
          enum: ['append', 'prepend', 'replace'],
          description: 'How to apply content changes: append adds at bottom, prepend adds at top, replace overwrites body.',
        },
        title: { type: 'string', description: 'Optional new title.' },
        content: { type: 'string', description: 'Markdown text to append, prepend, or replace with.' },
        checklistItemsToAdd: {
          type: 'array',
          items: { type: 'string' },
          description: 'Checklist item strings to add to a checklist note.',
        },
        toggleChecklistTexts: {
          type: 'array',
          items: { type: 'string' },
          description: 'Substrings matching checklist items whose checked state should be toggled.',
        },
      },
      required: ['noteId'],
    },
  },
  {
    name: 'manage_note_meta',
    description:
      'Immediately update note metadata: add/remove labels, change card background color, change whole-note text color, pin/unpin, or archive/unarchive.',
    parameters: {
      type: 'object',
      properties: {
        noteId: { type: 'string', description: 'The exact ID of the note.' },
        addLabels: { type: 'array', items: { type: 'string' } },
        removeLabels: { type: 'array', items: { type: 'string' } },
        color: { type: 'string', description: `Card background tint strictly from: ${COLOR_LIST_STR}.` },
        textColor: { type: 'string', description: `Whole-note text color strictly from: ${TEXT_COLOR_LIST_STR}. Use "default" to reset.` },
        isPinned: { type: 'boolean' },
        isArchived: { type: 'boolean' },
      },
      required: ['noteId'],
    },
  },
  {
    name: 'request_trash_note',
    description:
      'Request moving a note to Trash. Does NOT delete immediately — always shows an inline confirmation card for the user to approve.',
    parameters: {
      type: 'object',
      properties: {
        noteId: { type: 'string', description: 'The exact ID of the note to move to Trash.' },
        reason: { type: 'string', description: 'Short explanation shown in the confirmation card.' },
      },
      required: ['noteId'],
    },
  },
  {
    name: 'web_search',
    description:
      'Search the live web for current, factual, or external information. Use deliberately when fresh/external facts are needed—never call blindly for greetings or personal note-only questions.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Focused, high-signal web search query.' },
        maxResults: { type: 'number', description: 'Number of results (1-6, default 5).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'search_web_images',
    description:
      'Search free photos on the internet (Openverse & Wikimedia Commons) and open the inline photo picker preview so Zidan can choose and attach one directly to the open note.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Short, visual English photo search query (e.g. "minimalist desk laptop", "artificial intelligence robotics").',
        },
        maxResults: { type: 'number', description: 'Max photos to fetch (1-12, default 8).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'remember_fact',
    description:
      'Save a durable fact into Zidan’s permanent cross-session memory (identity, preference, favorite/love, recurring question, goal, or explicit remember/save request).',
    parameters: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: ['identity', 'preference', 'favorite', 'recurring', 'goal', 'fact'],
          description: 'Category that best fits the remembered fact.',
        },
        content: {
          type: 'string',
          description: 'Concise single-sentence fact worth remembering across sessions.',
        },
      },
      required: ['content'],
    },
  },
  {
    name: 'forget_memory',
    description: 'Delete a saved long-term memory by its ID when Zidan asks to forget it.',
    parameters: {
      type: 'object',
      properties: {
        memoryId: { type: 'string', description: 'Exact ID of the memory to remove.' },
      },
      required: ['memoryId'],
    },
  },
  {
    name: 'search_memories',
    description: 'Search Zidan’s permanent cross-session memories semantically.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Topic or fact to search memories for.' },
      },
      required: ['query'],
    },
  },
];

export interface AgentRunCallbacks {
  persistNote: (note: Note) => Promise<void>;
  saveMemory?: (input: {
    category: LongTermMemory['category'];
    content: string;
    source: LongTermMemory['source'];
  }) => Promise<{ record: LongTermMemory; isUpdate: boolean; previousMemory?: LongTermMemory }>;
  deleteMemory?: (memoryId: string) => Promise<LongTermMemory | null>;
  onStatus: (label: string) => void;
  onAction?: (action: ChatActionRecord) => void;
  onWebSources?: (sources: WebCitation[]) => void;
  onImageResults?: (query: string, images: WebImageCandidate[]) => void;
}

export interface AgentRunOptions {
  creds: ActiveProviderCreds;
  systemPrompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  userQuery: string;
  notes: Note[];
  memories?: LongTermMemory[];
  signal?: AbortSignal;
  callbacks: AgentRunCallbacks;
}

export interface AgentRunResult {
  reply: string;
  actions: ChatActionRecord[];
  webSources: WebCitation[];
  referencedNotes: Note[];
}

interface ParsedToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

function sanitizeColor(raw: unknown): NoteColor | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().toLowerCase();
  return VALID_COLOR_IDS.has(cleaned) ? (cleaned as NoteColor) : undefined;
}

function sanitizeStringArray(raw: unknown, max = 12): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim().slice(0, 200))
    .slice(0, max);
}

function sanitizeWebCitations(raw: unknown): WebCitation[] {
  if (!Array.isArray(raw)) return [];
  const out: WebCitation[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as { title?: unknown; url?: unknown; snippet?: unknown };
    const url = typeof obj.url === 'string' ? obj.url.trim() : '';
    if (!url || !isSafeUrl(url) || seen.has(url)) continue;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    } catch {
      continue;
    }
    seen.add(url);
    out.push({
      title: (typeof obj.title === 'string' ? obj.title.trim() : url).slice(0, 140),
      url,
      snippet: typeof obj.snippet === 'string' ? obj.snippet.trim().slice(0, 320) : undefined,
    });
  }
  return out;
}

async function runGeminiGroundedWebSearch(
  creds: ActiveProviderCreds,
  query: string,
  signal?: AbortSignal
): Promise<{ summary: string; results: WebCitation[] } | null> {
  if (creds.provider !== 'google' || !creds.apiKey.trim()) return null;
  const fast = getFastCreds(creds);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(fast.model)}:generateContent`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': fast.apiKey.trim(),
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `Search the web and return a concise, factual brief (key points, dates, numbers, and names) for the query: "${query}". Stay strictly grounded in search results.`,
              },
            ],
          },
        ],
        tools: [{ googleSearch: {} }],
      }),
      signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        groundingMetadata?: {
          groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
        };
      }>;
    };
    const candidate = data.candidates?.[0];
    const summary =
      candidate?.content?.parts
        ?.filter((p) => !p.thought)
        .map((p) => p.text ?? '')
        .join('')
        .trim() ?? '';
    const chunks = candidate?.groundingMetadata?.groundingChunks ?? [];
    const results = sanitizeWebCitations(
      chunks.map((c) => ({
        title: c.web?.title || c.web?.uri || 'Source',
        url: c.web?.uri || '',
      }))
    );
    if (!summary && results.length === 0) return null;
    return { summary, results };
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    return null;
  }
}

async function runDuckDuckGoWebSearch(
  query: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<{ results: WebCitation[]; error?: string }> {
  try {
    const res = await fetch('/api/web-search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, maxResults }),
      signal,
    });
    const data = (await res.json().catch(() => ({}))) as {
      results?: unknown;
      error?: string;
    };
    if (!res.ok) {
      return { results: [], error: data.error || `Search error (${res.status})` };
    }
    return { results: sanitizeWebCitations(data.results) };
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    return { results: [], error: 'Web search endpoint unavailable.' };
  }
}

function makeToolRunner(options: AgentRunOptions) {
  const notesMap = new Map<string, Note>(options.notes.map((n) => [n.id, n]));
  const actions: ChatActionRecord[] = [];
  const webSourcesMap = new Map<string, WebCitation>();
  const referencedNotesMap = new Map<string, Note>();

  const recordAction = (action: ChatActionRecord) => {
    actions.push(action);
    options.callbacks.onAction?.(action);
  };

  const addWebSources = (items: WebCitation[]) => {
    let added = false;
    for (const item of items) {
      if (!webSourcesMap.has(item.url)) {
        webSourcesMap.set(item.url, item);
        added = true;
      }
    }
    if (added) options.callbacks.onWebSources?.(Array.from(webSourcesMap.values()));
  };

  const execute = async (call: ParsedToolCall): Promise<Record<string, unknown>> => {
    const args = call.args || {};

    if (call.name === 'search_notes') {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      const limit = Math.max(1, Math.min(12, Number(args.limit) || 6));
      options.callbacks.onStatus(`Searching notebook for “${query.slice(0, 36)}”...`);
      const allActive = Array.from(notesMap.values()).filter((n) => !n.isTrashed);
      const hits = await hybridSearchNotes(allActive, query, options.creds, {
        limit,
        signal: options.signal,
      });
      for (const h of hits) referencedNotesMap.set(h.note.id, h.note);
      return {
        totalScanned: allActive.length,
        matches: hits.map((h) => ({
          noteId: h.note.id,
          title: h.note.title || 'Untitled note',
          labels: h.note.labels,
          updatedAt: h.note.updatedAt.slice(0, 10),
          matchReason: h.reason,
          score: Number(h.score.toFixed(3)),
          excerpt: getNotePlainText(h.note).slice(0, 500),
        })),
      };
    }

    if (call.name === 'read_note') {
      const noteId = typeof args.noteId === 'string' ? args.noteId.trim() : '';
      const target = notesMap.get(noteId);
      if (!target || target.isTrashed) {
        return { error: `Note not found for ID "${noteId}". Call search_notes first to locate it.` };
      }
      options.callbacks.onStatus(`Reading “${target.title || 'Untitled'}”...`);
      referencedNotesMap.set(target.id, target);
      return {
        noteId: target.id,
        title: target.title,
        isChecklist: target.isChecklist,
        content: target.content.slice(0, 6000),
        checklistItems: target.checklistItems,
        labels: target.labels,
        color: target.color,
        isPinned: target.isPinned,
        isArchived: target.isArchived,
        updatedAt: target.updatedAt,
      };
    }

    if (call.name === 'create_note') {
      const title = (typeof args.title === 'string' ? args.title.trim() : '').slice(0, 120) || 'Untitled note';
      const content = typeof args.content === 'string' ? args.content : '';
      const checklistTexts = sanitizeStringArray(args.checklistItems, 50);
      const isChecklist = Boolean(args.isChecklist) || (checklistTexts.length > 0 && !content.trim());
      const checklistItems: ChecklistItem[] = checklistTexts.map((text) => ({
        id: createId('chk'),
        text,
        checked: false,
      }));
      const labels = sanitizeStringArray(args.labels, 5).map((l) => l.slice(0, 32));
      const color = sanitizeColor(args.color) ?? 'mist';
      const isPinned = Boolean(args.isPinned);
      const now = new Date().toISOString();

      const newNote: Note = {
        id: createId('note'),
        title,
        content: isChecklist ? '' : content,
        isChecklist,
        checklistItems,
        color,
        labels,
        isPinned,
        isArchived: false,
        isTrashed: false,
        textSize: 'md',
        attachments: [],
        createdAt: now,
        updatedAt: now,
        syncStatus: 'local',
      };

      options.callbacks.onStatus(`Creating note “${title.slice(0, 36)}”...`);
      await options.callbacks.persistNote(newNote);
      notesMap.set(newNote.id, newNote);
      referencedNotesMap.set(newNote.id, newNote);

      recordAction({
        id: createId('act'),
        tool: 'create_note',
        status: 'completed',
        noteId: newNote.id,
        noteTitle: newNote.title,
        summary: `Created note`,
        detail: labels.length > 0 ? `Labels: ${labels.join(', ')}` : undefined,
        undoSnapshot: { kind: 'created' },
      });

      return {
        status: 'created',
        noteId: newNote.id,
        title: newNote.title,
        labels: newNote.labels,
        color: newNote.color,
      };
    }

    if (call.name === 'update_note') {
      const noteId = typeof args.noteId === 'string' ? args.noteId.trim() : '';
      const target = notesMap.get(noteId);
      if (!target || target.isTrashed) {
        return { error: `Note not found for ID "${noteId}". Call search_notes first.` };
      }
      const mode =
        args.mode === 'prepend' || args.mode === 'replace' ? args.mode : 'append';
      const newTitle =
        typeof args.title === 'string' && args.title.trim()
          ? args.title.trim().slice(0, 120)
          : target.title;
      const incomingContent = typeof args.content === 'string' ? args.content : undefined;
      const addItems = sanitizeStringArray(args.checklistItemsToAdd, 30);
      const toggleTexts = sanitizeStringArray(args.toggleChecklistTexts, 30).map((s) =>
        s.toLowerCase()
      );

      let nextContent = target.content;
      let nextChecklist = [...target.checklistItems];
      let nextIsChecklist = target.isChecklist;

      if (incomingContent !== undefined) {
        if (nextIsChecklist && addItems.length === 0 && mode === 'replace') {
          nextIsChecklist = false;
          nextContent = incomingContent;
        } else if (mode === 'replace') {
          nextContent = incomingContent;
        } else if (mode === 'prepend') {
          nextContent = [incomingContent.trim(), target.content.trim()].filter(Boolean).join('\n\n');
        } else {
          nextContent = [target.content.trim(), incomingContent.trim()].filter(Boolean).join('\n\n');
        }
      }

      if (addItems.length > 0) {
        nextIsChecklist = true;
        for (const text of addItems) {
          nextChecklist.push({ id: createId('chk'), text, checked: false });
        }
      }
      if (toggleTexts.length > 0 && nextChecklist.length > 0) {
        nextChecklist = nextChecklist.map((item) => {
          const hit = toggleTexts.some((sub) => item.text.toLowerCase().includes(sub));
          return hit ? { ...item, checked: !item.checked } : item;
        });
      }

      const previousSnapshot: Note = {
        ...target,
        checklistItems: target.checklistItems.map((i) => ({ ...i })),
        labels: [...target.labels],
      };

      const updated: Note = {
        ...target,
        title: newTitle,
        content: nextContent,
        isChecklist: nextIsChecklist,
        checklistItems: nextChecklist,
        updatedAt: new Date().toISOString(),
        syncStatus: 'local',
      };

      options.callbacks.onStatus(`Updating “${updated.title || 'Untitled'}”...`);
      await options.callbacks.persistNote(updated);
      notesMap.set(updated.id, updated);
      referencedNotesMap.set(updated.id, updated);

      const summary =
        addItems.length > 0
          ? `Added ${addItems.length} item${addItems.length > 1 ? 's' : ''}`
          : mode === 'replace'
            ? 'Rewrote note'
            : mode === 'prepend'
              ? 'Added to top'
              : 'Appended to note';

      recordAction({
        id: createId('act'),
        tool: 'update_note',
        status: 'completed',
        noteId: updated.id,
        noteTitle: updated.title || 'Untitled note',
        summary,
        undoSnapshot: { kind: 'updated', previousNote: previousSnapshot },
      });

      return { status: 'updated', noteId: updated.id, title: updated.title };
    }

    if (call.name === 'manage_note_meta') {
      const noteId = typeof args.noteId === 'string' ? args.noteId.trim() : '';
      const target = notesMap.get(noteId);
      if (!target || target.isTrashed) {
        return { error: `Note not found for ID "${noteId}".` };
      }

      const previousSnapshot: Note = {
        ...target,
        checklistItems: target.checklistItems.map((i) => ({ ...i })),
        labels: [...target.labels],
      };

      const addLabels = sanitizeStringArray(args.addLabels, 6);
      const removeSet = new Set(sanitizeStringArray(args.removeLabels, 6).map((l) => l.toLowerCase()));
      const mergedLabels = Array.from(
        new Set([...target.labels.filter((l) => !removeSet.has(l.toLowerCase())), ...addLabels])
      );
      const color = sanitizeColor(args.color) ?? target.color;
      const requestedTextColor: NoteTextColor | null =
        typeof args.textColor === 'string' ? normalizeTextColorId(args.textColor) : null;
      const nextTextColor =
        requestedTextColor === 'default'
          ? undefined
          : requestedTextColor ?? target.textColor;
      const isPinned = typeof args.isPinned === 'boolean' ? args.isPinned : target.isPinned;
      const isArchived = typeof args.isArchived === 'boolean' ? args.isArchived : target.isArchived;

      const updated: Note = {
        ...target,
        labels: mergedLabels,
        color,
        textColor: nextTextColor,
        isPinned,
        isArchived,
        updatedAt: new Date().toISOString(),
        syncStatus: 'local',
      };

      options.callbacks.onStatus(`Organizing “${updated.title || 'Untitled'}”...`);
      await options.callbacks.persistNote(updated);
      notesMap.set(updated.id, updated);
      referencedNotesMap.set(updated.id, updated);

      const changes: string[] = [];
      if (addLabels.length > 0) changes.push(`+${addLabels.join(', ')}`);
      if (removeSet.size > 0) changes.push(`removed ${removeSet.size} label(s)`);
      if (typeof args.isPinned === 'boolean') changes.push(isPinned ? 'pinned' : 'unpinned');
      if (typeof args.isArchived === 'boolean') changes.push(isArchived ? 'archived' : 'unarchived');
      if (args.color) {
        changes.push(color !== target.color ? `card → ${color}` : `card already ${color}`);
      }
      if (requestedTextColor) {
        const display = requestedTextColor === 'default' ? 'default' : requestedTextColor;
        changes.push(
          nextTextColor !== target.textColor
            ? `text → ${display}`
            : `text already ${display}`
        );
      }

      recordAction({
        id: createId('act'),
        tool: 'manage_note_meta',
        status: 'completed',
        noteId: updated.id,
        noteTitle: updated.title || 'Untitled note',
        summary: 'Updated note details',
        detail: changes.join(' · ') || undefined,
        undoSnapshot: { kind: 'updated', previousNote: previousSnapshot },
      });

      return {
        status: 'updated',
        noteId: updated.id,
        labels: updated.labels,
        color,
        textColor: nextTextColor ?? 'default',
        isPinned,
        isArchived,
      };
    }

    if (call.name === 'request_trash_note') {
      const noteId = typeof args.noteId === 'string' ? args.noteId.trim() : '';
      const target = notesMap.get(noteId);
      if (!target || target.isTrashed) {
        return { error: `Note not found for ID "${noteId}".` };
      }
      const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 180) : undefined;
      referencedNotesMap.set(target.id, target);
      recordAction({
        id: createId('act'),
        tool: 'request_trash_note',
        status: 'pending_confirm',
        noteId: target.id,
        noteTitle: target.title || 'Untitled note',
        summary: 'Confirm move to Trash',
        detail: reason,
      });
      return {
        status: 'awaiting_user_confirmation',
        noteId: target.id,
        title: target.title || 'Untitled note',
        instruction:
          'A Trash confirmation card has been shown to Zidan. Do NOT claim the note is already deleted—ask him to confirm using the card.',
      };
    }

    if (call.name === 'web_search') {
      const query = (typeof args.query === 'string' ? args.query.trim() : '').slice(0, 260);
      const maxResults = Math.max(1, Math.min(6, Number(args.maxResults) || 5));
      if (!query) return { error: 'Missing search query.' };

      const useGeminiFirst = options.creds.provider === 'google';
      options.callbacks.onStatus(
        useGeminiFirst
          ? `Searching Google for “${query.slice(0, 38)}”...`
          : `Searching web (DuckDuckGo) for “${query.slice(0, 38)}”...`
      );

      if (useGeminiFirst) {
        const grounded = await runGeminiGroundedWebSearch(options.creds, query, options.signal);
        if (grounded && (grounded.summary || grounded.results.length > 0)) {
          addWebSources(grounded.results);
          return {
            provider: 'google_search',
            query,
            groundedSummary: grounded.summary,
            results: grounded.results.map((r) => ({ title: r.title, url: r.url })),
          };
        }
      }

      const ddg = await runDuckDuckGoWebSearch(query, maxResults, options.signal);
      if (ddg.results.length > 0) addWebSources(ddg.results);
      return {
        provider: 'duckduckgo',
        query,
        results: ddg.results,
        ...(ddg.error ? { error: ddg.error } : {}),
      };
    }

    if (call.name === 'search_web_images') {
      const query = (typeof args.query === 'string' ? args.query.trim() : '').slice(0, 180);
      const maxResults = Math.max(1, Math.min(12, Number(args.maxResults) || 8));
      if (!query) return { error: 'Provide a visual query for photo search.' };
      if (!options.callbacks.onImageResults) {
        return {
          status: 'open_editor_required',
          instruction:
            'Tell Zidan to open this note in the editor and use the Web Photo picker (or Ask AI inside the editor) to preview and attach internet photos.',
        };
      }
      options.callbacks.onStatus(`Finding photos for “${query.slice(0, 34)}”...`);
      const res = await searchWebImages(query, maxResults, options.signal);
      options.callbacks.onImageResults(query, res.results);
      recordAction({
        id: createId('act'),
        tool: 'search_web_images',
        status: 'completed',
        summary:
          res.results.length > 0
            ? `Found ${res.results.length} photo${res.results.length === 1 ? '' : 's'}`
            : 'No photos found',
        detail: query,
      });
      return {
        status: res.results.length > 0 ? 'picker_opened' : 'no_results',
        query,
        count: res.results.length,
        provider: res.provider,
        ...(res.error ? { error: res.error } : {}),
        instruction:
          res.results.length > 0
            ? 'The inline Web Photo picker is now open with clickable thumbnails. Briefly tell Zidan to click the photo he wants to attach.'
            : 'No photos matched. Suggest a shorter English visual query.',
      };
    }

    if (call.name === 'remember_fact') {
      const content = sanitizeMemoryContent(args.content);
      const category = sanitizeMemoryCategory(args.category);
      if (!content) return { error: 'Provide a concise fact to remember.' };
      if (!options.callbacks.saveMemory) {
        return { error: 'Long-term memory store is not connected.' };
      }
      options.callbacks.onStatus('Saving to memory...');
      const saved = await options.callbacks.saveMemory({
        category,
        content,
        source: 'explicit',
      });
      recordAction({
        id: createId('act'),
        tool: 'remember_fact',
        status: 'completed',
        memoryId: saved.record.id,
        memoryCategory: saved.record.category,
        summary: saved.isUpdate ? 'Updated memory' : 'Saved to memory',
        detail: `${getMemoryCategoryLabel(saved.record.category)} · ${saved.record.content}`,
        undoSnapshot:
          saved.isUpdate && saved.previousMemory
            ? { kind: 'memory_updated', previousMemory: saved.previousMemory }
            : { kind: 'memory_created' },
      });
      return {
        status: saved.isUpdate ? 'updated' : 'saved',
        memoryId: saved.record.id,
        category: saved.record.category,
        content: saved.record.content,
      };
    }

    if (call.name === 'forget_memory') {
      const memoryId = typeof args.memoryId === 'string' ? args.memoryId.trim() : '';
      if (!memoryId || !options.callbacks.deleteMemory) {
        return { error: 'Provide a valid memoryId from search_memories.' };
      }
      options.callbacks.onStatus('Removing memory...');
      const deleted = await options.callbacks.deleteMemory(memoryId);
      if (!deleted) {
        return { error: `No memory found for ID "${memoryId}".` };
      }
      recordAction({
        id: createId('act'),
        tool: 'forget_memory',
        status: 'completed',
        memoryId: deleted.id,
        memoryCategory: deleted.category,
        summary: 'Removed from memory',
        detail: deleted.content,
        undoSnapshot: { kind: 'memory_deleted', previousMemory: deleted },
      });
      return { status: 'deleted', memoryId: deleted.id, content: deleted.content };
    }

    if (call.name === 'search_memories') {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      const hits = searchMemoriesLocal(options.memories ?? [], query, 10);
      return {
        totalSaved: (options.memories ?? []).length,
        matches: hits.map((m) => ({
          memoryId: m.id,
          category: m.category,
          content: m.content,
          hitCount: m.hitCount,
        })),
      };
    }

    return { error: `Unknown tool "${call.name}".` };
  };

  return {
    execute,
    getActions: () => actions,
    getWebSources: () => Array.from(webSourcesMap.values()),
    getReferencedNotes: () => Array.from(referencedNotesMap.values()),
  };
}

function getGeminiToolDeclarations() {
  return AGENT_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
}

function getOpenAITools() {
  return AGENT_TOOLS.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

function formatApiError(provider: ActiveProviderCreds['provider'], status: number, bodyText: string): Error {
  const name = AI_PROVIDERS[provider].name;
  let detail = '';
  try {
    const parsed = JSON.parse(bodyText);
    detail = parsed?.error?.message || parsed?.message || parsed?.error || '';
  } catch {
    detail = bodyText.slice(0, 160);
  }
  if (status === 401 || status === 403) {
    return new Error(`${name} rejected your API key (${status}). Double-check the key in Vault & Keys.`);
  }
  if (status === 429) {
    return new Error(`${name} rate limit reached (429). Wait a moment or switch to another free model.`);
  }
  return new Error(`${name} returned an error (${status})${detail ? `: ${String(detail).slice(0, 180)}` : '.'}`);
}

async function runGeminiAgentLoop(
  options: AgentRunOptions,
  runner: ReturnType<typeof makeToolRunner>
): Promise<string> {
  const contents: Array<Record<string, unknown>> = [
    ...options.history.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    })),
    { role: 'user', parts: [{ text: options.userQuery }] },
  ];

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(options.creds.model)}:generateContent`;
  const tools = [{ functionDeclarations: getGeminiToolDeclarations() }];

  for (let step = 0; step < MAX_AGENT_STEPS; step++) {
    options.callbacks.onStatus(step === 0 ? 'Thinking...' : 'Synthesizing...');
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': options.creds.apiKey.trim(),
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: options.systemPrompt }] },
        contents,
        tools,
      }),
      signal: options.signal,
    });

    if (!res.ok) {
      const body = await res.text();
      const lower = body.toLowerCase();
      const isKeyError = lower.includes('api_key_invalid') || lower.includes('api key not valid');
      if (!isKeyError && (res.status === 400 || res.status === 404)) {
        throw new Error(`TOOL_UNSUPPORTED:${body}`);
      }
      throw formatApiError('google', res.status, body);
    }

    const data = (await res.json()) as {
      candidates?: Array<{
        content?: {
          role?: string;
          parts?: Array<{
            text?: string;
            thought?: boolean;
            thoughtSignature?: string;
            functionCall?: { name?: string; args?: Record<string, unknown>; id?: string };
          }>;
        };
      }>;
    };

    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const functionCalls = parts
      .filter((p) => p.functionCall && typeof p.functionCall.name === 'string')
      .map((p, idx) => ({
        id: p.functionCall?.id || `fc_${step}_${idx}`,
        name: p.functionCall!.name!,
        args: (p.functionCall?.args && typeof p.functionCall.args === 'object'
          ? p.functionCall.args
          : {}) as Record<string, unknown>,
      }));

    if (functionCalls.length === 0) {
      return parts
        .filter((p) => !p.thought && typeof p.text === 'string')
        .map((p) => p.text!)
        .join('')
        .trim();
    }

    // Preserve exact model turn (including thoughtSignature) for multi-step tool continuation
    contents.push({ role: 'model', parts });

    const responseParts = await Promise.all(
      functionCalls.map(async (call) => {
        const result = await runner.execute(call);
        return {
          functionResponse: {
            name: call.name,
            response: result,
          },
        };
      })
    );

    contents.push({ role: 'user', parts: responseParts });
  }

  return 'Done — I completed those steps for you.';
}

async function runOpenAIAgentLoop(
  options: AgentRunOptions,
  runner: ReturnType<typeof makeToolRunner>
): Promise<string> {
  const provider = options.creds.provider as Exclude<ActiveProviderCreds['provider'], 'google'>;
  const endpoint =
    provider === 'openrouter'
      ? 'https://openrouter.ai/api/v1/chat/completions'
      : 'https://api.groq.com/openai/v1/chat/completions';

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${options.creds.apiKey.trim()}`,
  };
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = window.location.origin;
    headers['X-Title'] = 'Z-Notes AI Notebook';
  }

  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: options.systemPrompt },
    ...options.history.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: options.userQuery },
  ];

  const tools = getOpenAITools();

  for (let step = 0; step < MAX_AGENT_STEPS; step++) {
    options.callbacks.onStatus(step === 0 ? 'Thinking...' : 'Synthesizing...');
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: options.creds.model,
        messages,
        tools,
        tool_choice: 'auto',
      }),
      signal: options.signal,
    });

    if (!res.ok) {
      const body = await res.text();
      if (res.status === 400 || res.status === 404 || res.status === 422) {
        throw new Error(`TOOL_UNSUPPORTED:${body}`);
      }
      throw formatApiError(provider, res.status, body);
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          role?: string;
          content?: string | null;
          tool_calls?: Array<{
            id?: string;
            type?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };

    const assistantMsg = data.choices?.[0]?.message;
    const rawToolCalls = assistantMsg?.tool_calls ?? [];

    if (rawToolCalls.length === 0) {
      return (assistantMsg?.content ?? '').trim();
    }

    messages.push(assistantMsg as Record<string, unknown>);

    for (let idx = 0; idx < rawToolCalls.length; idx++) {
      const tc = rawToolCalls[idx];
      const name = tc.function?.name ?? '';
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = JSON.parse(tc.function?.arguments || '{}') as Record<string, unknown>;
      } catch {
        parsedArgs = {};
      }
      const result = await runner.execute({
        id: tc.id || `tc_${step}_${idx}`,
        name,
        args: parsedArgs,
      });
      messages.push({
        role: 'tool',
        tool_call_id: tc.id || `tc_${step}_${idx}`,
        content: JSON.stringify(result),
      });
    }
  }

  return 'Done — I completed those steps for you.';
}

/**
 * Fallback structured JSON agent loop for free-tier models that don't support native tool calling.
 * Lets any model reason step-by-step, call DuckDuckGo web search, search/read notes, and create/edit notes.
 */
async function runStructuredJsonAgentLoop(
  options: AgentRunOptions,
  runner: ReturnType<typeof makeToolRunner>
): Promise<string> {
  const toolSpec = AGENT_TOOLS.map(
    (t) => `- ${t.name}: ${t.description} Params: ${JSON.stringify(t.parameters.properties)}`
  ).join('\n');

  const sys = `${options.systemPrompt}

## Action Protocol (JSON Mode)
You can call tools by responding ONLY with valid JSON matching:
{"thought":"brief reasoning","toolCalls":[{"name":"tool_name","args":{}}],"finalAnswer":""}
When you are ready to respond to Zidan (after running any needed tools), set "toolCalls": [] and write your Markdown reply inside "finalAnswer".

Available tools:
${toolSpec}`;

  const scratch: ProviderMessage[] = [
    { role: 'system', content: sys },
    ...options.history.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: options.userQuery },
  ];

  for (let step = 0; step < MAX_AGENT_STEPS; step++) {
    options.callbacks.onStatus(step === 0 ? 'Thinking...' : 'Synthesizing...');
    const raw = await callNonStreaming(options.creds, scratch, {
      jsonMode: true,
      signal: options.signal,
    });

    let parsed: {
      toolCalls?: Array<{ name?: string; args?: Record<string, unknown> }>;
      finalAnswer?: string;
    };
    try {
      parsed = extractJsonObject(raw) as typeof parsed;
    } catch {
      // Model answered plainly instead of JSON
      return raw.trim();
    }

    const calls = (parsed.toolCalls ?? []).filter((c) => typeof c.name === 'string' && c.name.trim());
    if (calls.length === 0) {
      return (parsed.finalAnswer ?? raw).trim();
    }

    const toolOutputs: Array<{ name: string; result: Record<string, unknown> }> = [];
    for (let i = 0; i < calls.length; i++) {
      const c = calls[i];
      const result = await runner.execute({
        id: `json_${step}_${i}`,
        name: c.name!,
        args: (c.args && typeof c.args === 'object' ? c.args : {}) as Record<string, unknown>,
      });
      toolOutputs.push({ name: c.name!, result });
    }

    scratch.push({ role: 'assistant', content: raw });
    scratch.push({
      role: 'user',
      content: `Tool results:\n${JSON.stringify(toolOutputs)}\nNow continue reasoning: call another tool if needed or return toolCalls: [] with your finalAnswer.`,
    });
  }

  return 'Done — I completed those steps for you.';
}

export async function runZNoteAgent(options: AgentRunOptions): Promise<AgentRunResult> {
  const runner = makeToolRunner(options);
  let reply = '';

  try {
    reply =
      options.creds.provider === 'google'
        ? await runGeminiAgentLoop(options, runner)
        : await runOpenAIAgentLoop(options, runner);
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    const message = (err as Error).message || '';
    if (message.startsWith('TOOL_UNSUPPORTED:')) {
      reply = await runStructuredJsonAgentLoop(options, runner);
    } else {
      throw err;
    }
  }

  return {
    reply: reply || 'Done.',
    actions: runner.getActions(),
    webSources: runner.getWebSources(),
    referencedNotes: runner.getReferencedNotes(),
  };
}
