import { useMemo, useState } from 'react';
import {
  Brain,
  Check,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  formatRelativeDate,
  MEMORY_CATEGORIES,
  type LongTermMemory,
  type MemoryCategory,
} from '../types';
import { getMemoryCategoryLabel } from '../lib/aiProviders';

interface AIMemoryPanelProps {
  memories: LongTermMemory[];
  sessionSummary: string;
  summarizedCount: number;
  lastCompactedAt?: string;
  onAddMemory: (category: MemoryCategory, content: string) => Promise<void>;
  onUpdateMemory: (memory: LongTermMemory, category: MemoryCategory, content: string) => Promise<void>;
  onDeleteMemory: (memoryId: string) => Promise<void>;
  onRequestClearAll: () => void;
}

const SOURCE_LABELS: Record<LongTermMemory['source'], string> = {
  explicit: 'Saved',
  auto: 'Auto',
  compaction: 'Compacted',
};

export function AIMemoryPanel({
  memories,
  sessionSummary,
  summarizedCount,
  lastCompactedAt,
  onAddMemory,
  onUpdateMemory,
  onDeleteMemory,
  onRequestClearAll,
}: AIMemoryPanelProps) {
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<MemoryCategory | 'all'>('all');
  const [adding, setAdding] = useState(false);
  const [draftCategory, setDraftCategory] = useState<MemoryCategory>('preference');
  const [draftContent, setDraftContent] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editCategory, setEditCategory] = useState<MemoryCategory>('fact');
  const [editContent, setEditContent] = useState('');
  const [saving, setSaving] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return memories.filter((m) => {
      if (categoryFilter !== 'all' && m.category !== categoryFilter) return false;
      if (q && !m.content.toLowerCase().includes(q) && !m.category.includes(q)) return false;
      return true;
    });
  }, [memories, query, categoryFilter]);

  const handleAddSubmit = async () => {
    const clean = draftContent.trim();
    if (!clean || saving) return;
    setSaving(true);
    try {
      await onAddMemory(draftCategory, clean);
      setDraftContent('');
      setAdding(false);
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (mem: LongTermMemory) => {
    setEditingId(mem.id);
    setEditCategory(mem.category);
    setEditContent(mem.content);
  };

  const handleEditSubmit = async (mem: LongTermMemory) => {
    const clean = editContent.trim();
    if (!clean || saving) return;
    setSaving(true);
    try {
      await onUpdateMemory(mem, editCategory, clean);
      setEditingId(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-2 border-b border-slate-900/[0.06] px-3 py-2.5 dark:border-cyan-300/12">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-sky-100">
            <Brain className="h-3.5 w-3.5 text-teal-600 dark:text-cyan-300" />
            <span>Long-term memory</span>
            <span className="text-[11px] font-normal text-slate-400 dark:text-sky-300/55">
              ({memories.length})
            </span>
          </div>
          <button
            type="button"
            onClick={() => setAdding((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg bg-teal-600/12 px-2 py-1 text-[11px] font-medium text-teal-800 hover:bg-teal-600/20 dark:bg-cyan-400/16 dark:text-teal-200 dark:hover:bg-cyan-400/25 cove-transition"
          >
            <Plus className="h-3 w-3" />
            <span>Add</span>
          </button>
        </div>

        {adding && (
          <div className="space-y-1.5 rounded-xl border border-teal-500/25 bg-white/80 p-2.5 dark:border-cyan-300/20 dark:bg-[#06152D]/85">
            <select
              value={draftCategory}
              onChange={(e) => setDraftCategory(e.target.value as MemoryCategory)}
              className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 dark:border-cyan-300/20 dark:bg-[#051024] dark:text-sky-100"
            >
              {MEMORY_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            <textarea
              rows={2}
              dir="auto"
              value={draftContent}
              onChange={(e) => setDraftContent(e.target.value)}
              placeholder="Example: Prefers concise bullet answers in English"
              className="w-full resize-none rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none dark:border-cyan-300/20 dark:bg-[#051024] dark:text-sky-50"
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setAdding(false);
                  setDraftContent('');
                }}
                className="rounded-md px-2 py-1 text-[11px] text-slate-500 hover:text-slate-800 dark:text-sky-200/70 dark:hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!draftContent.trim() || saving}
                onClick={() => void handleAddSubmit()}
                className="cove-accent-btn rounded-md px-2.5 py-1 text-[11px] font-medium disabled:opacity-40"
              >
                Save memory
              </button>
            </div>
          </div>
        )}

        <div className="flex items-center gap-1.5 rounded-lg border border-slate-900/[0.08] bg-white/70 px-2.5 py-1.5 dark:border-cyan-300/18 dark:bg-[#051024]/70">
          <Search className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-sky-300/55" />
          <input
            type="text"
            dir="auto"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter memories..."
            className="w-full bg-transparent text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-sky-50 dark:placeholder:text-sky-300/45"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear filter"
              className="text-slate-400 hover:text-slate-700 dark:hover:text-white"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        <div className="cove-scroll flex gap-1 overflow-x-auto pb-0.5">
          <button
            type="button"
            onClick={() => setCategoryFilter('all')}
            className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium cove-transition ${
              categoryFilter === 'all'
                ? 'bg-teal-600/15 text-teal-800 dark:bg-cyan-400/20 dark:text-teal-200'
                : 'text-slate-500 hover:bg-slate-900/5 dark:text-sky-200/65 dark:hover:bg-white/10'
            }`}
          >
            All
          </button>
          {MEMORY_CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setCategoryFilter(c.id)}
              className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium cove-transition ${
                categoryFilter === c.id
                  ? 'bg-teal-600/15 text-teal-800 dark:bg-cyan-400/20 dark:text-teal-200'
                  : 'text-slate-500 hover:bg-slate-900/5 dark:text-sky-200/65 dark:hover:bg-white/10'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      <div className="cove-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto px-3 py-3">
        {sessionSummary.trim() && (
          <div className="rounded-xl border border-sky-500/20 bg-sky-50/75 p-2.5 text-xs dark:border-sky-300/20 dark:bg-[#082240]/65">
            <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-sky-800 dark:text-sky-200">
              <span>Active session summary ({summarizedCount} msgs)</span>
              {lastCompactedAt && (
                <span className="font-normal opacity-75">
                  {formatRelativeDate(lastCompactedAt)}
                </span>
              )}
            </div>
            <p
              dir="auto"
              className="mt-1 whitespace-pre-wrap text-[11.5px] leading-relaxed text-slate-600 dark:text-sky-100/80"
            >
              {sessionSummary}
            </p>
          </div>
        )}

        {filtered.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-900/12 bg-white/45 px-4 py-6 text-center dark:border-cyan-300/20 dark:bg-white/[0.03]">
            <Brain className="mx-auto h-6 w-6 text-teal-600/60 dark:text-cyan-300/60" />
            <p className="mt-2 text-xs font-medium text-slate-700 dark:text-sky-100">
              {memories.length === 0 ? 'No saved memories yet' : 'No matching memories'}
            </p>
            <p className="mt-1 text-[11.5px] leading-relaxed text-slate-500 dark:text-sky-200/65">
              {memories.length === 0
                ? 'Tell Z-Note to remember something, or just chat—it automatically learns your identity, preferences, favorites, and recurring topics.'
                : 'Try a different keyword or category filter.'}
            </p>
          </div>
        ) : (
          filtered.map((mem) => {
            const isEditing = editingId === mem.id;
            return (
              <div
                key={mem.id}
                className="rounded-xl border border-slate-900/[0.08] bg-white/75 p-2.5 text-xs dark:border-cyan-300/16 dark:bg-[#071934]/70"
              >
                {isEditing ? (
                  <div className="space-y-1.5">
                    <select
                      value={editCategory}
                      onChange={(e) => setEditCategory(e.target.value as MemoryCategory)}
                      className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 dark:border-cyan-300/20 dark:bg-[#051024] dark:text-sky-100"
                    >
                      {MEMORY_CATEGORIES.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                    <textarea
                      rows={2}
                      dir="auto"
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      className="w-full resize-none rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-900 focus:outline-none dark:border-cyan-300/20 dark:bg-[#051024] dark:text-sky-50"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded-md p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white"
                        aria-label="Cancel edit"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={!editContent.trim() || saving}
                        onClick={() => void handleEditSubmit(mem)}
                        className="rounded-md bg-teal-600 p-1 text-white hover:bg-teal-700 disabled:opacity-40"
                        aria-label="Save edit"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                        <span className="font-semibold text-teal-700 dark:text-cyan-300">
                          {getMemoryCategoryLabel(mem.category)}
                        </span>
                        <span className="text-slate-400 dark:text-sky-300/45">
                          · {SOURCE_LABELS[mem.source]}
                        </span>
                        {mem.hitCount >= 2 && (
                          <span className="text-sky-700 dark:text-sky-300">
                            · {mem.hitCount}×
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => startEdit(mem)}
                          aria-label="Edit memory"
                          className="rounded p-1 text-slate-400 hover:bg-slate-900/5 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteMemory(mem.id)}
                          aria-label="Delete memory"
                          className="rounded p-1 text-slate-400 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-300"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    <p
                      dir="auto"
                      className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-slate-800 dark:text-sky-50/90"
                    >
                      {mem.content}
                    </p>
                  </>
                )}
              </div>
            );
          })
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between border-t border-slate-900/[0.06] px-3 py-2 text-[11px] text-slate-500 dark:border-cyan-300/12 dark:text-sky-200/60">
        <span>Stored locally on this device</span>
        {memories.length > 0 && (
          <button
            type="button"
            onClick={onRequestClearAll}
            className="font-medium text-rose-600 hover:underline dark:text-rose-300"
          >
            Clear all
          </button>
        )}
      </div>
    </div>
  );
}
