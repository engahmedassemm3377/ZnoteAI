import React, { useEffect, useRef, useState } from 'react';
import { Pin, X } from 'lucide-react';
import {
  createId,
  getNoteColorClass,
  getTextSizeMeta,
  type ChatActionRecord,
  type ChecklistItem,
  type HighlightColor,
  type LongTermMemory,
  type MemoryCategory,
  type MemorySource,
  type Note,
  type NoteColor,
  type NoteTextColor,
  type WebImageCandidate,
} from '../types';
import {
  buildNotesContext,
  buildZNoteSystemPrompt,
  extractMemoriesFromMessages,
  formatMemoriesForPrompt,
  getMemoryCategoryLabel,
  hasMemorySignal,
  runZNoteAgent,
  selectRelevantMemories,
  type ActiveProviderCreds,
  type TransformKind,
} from '../lib/aiProviders';
import { downloadWebImageAsFile, searchWebImages } from '../lib/webImageSearch';
import { NoteEditorAICommandBar, NoteEditorAIResultStrip, type EditorAIResultState } from './NoteEditorAICommand';
import { NoteEditorBody } from './NoteEditorBody';
import { NoteEditorFooter } from './NoteEditorFooter';
import { NoteEditorToolbar } from './NoteEditorToolbar';
import { NoteWebPhotoPicker } from './NoteWebPhotoPicker';

interface NoteEditorModalProps {
  note: Note | null;
  allNotes: Note[];
  isDark: boolean;
  allLabels: string[];
  aiReady: boolean;
  creds: ActiveProviderCreds | null;
  memories: LongTermMemory[];
  onClose: () => void;
  onUpdate: (updated: Note) => void;
  onAddAttachments: (noteId: string, files: File[]) => Promise<void>;
  onRemoveAttachment: (noteId: string, attId: string) => Promise<void>;
  onTrash: (note: Note) => void;
  onAITransform: (note: Note, kind: TransformKind) => Promise<string | null>;
  onAISuggest: (note: Note) => Promise<{ title: string; labels: string[]; color: NoteColor } | null>;
  onSaveMemory: (input: {
    category: MemoryCategory;
    content: string;
    source: MemorySource;
  }) => Promise<{ record: LongTermMemory; isUpdate: boolean; previousMemory?: LongTermMemory }>;
  onDeleteMemory: (memoryId: string) => Promise<LongTermMemory | null>;
  onRestoreMemory: (memory: LongTermMemory) => Promise<void>;
  onOpenVault?: (tab?: 'keys' | 'sync' | 'folder') => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

function cloneNoteSnapshot(note: Note): Note {
  return {
    ...note,
    checklistItems: note.checklistItems.map((i) => ({ ...i })),
    labels: [...note.labels],
    attachments: note.attachments.map((a) => ({ ...a })),
  };
}

export const NoteEditorModal: React.FC<NoteEditorModalProps> = ({
  note,
  allNotes,
  isDark,
  allLabels,
  aiReady,
  creds,
  memories,
  onClose,
  onUpdate,
  onAddAttachments,
  onRemoveAttachment,
  onTrash,
  onAITransform,
  onAISuggest,
  onSaveMemory,
  onDeleteMemory,
  onRestoreMemory,
  onOpenVault,
  onNotify,
}) => {
  const [mode, setMode] = useState<'edit' | 'split' | 'preview'>('edit');
  const [showColors, setShowColors] = useState(false);
  const [showLabels, setShowLabels] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [showReminder, setShowReminder] = useState(false);
  const [labelDraft, setLabelDraft] = useState('');
  const [aiLoading, setAiLoading] = useState<string | null>(null);
  const [aiPreview, setAiPreview] = useState<{ label: string; text: string } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // In-editor AI command bar & instant Undo state
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandPrompt, setCommandPrompt] = useState('');
  const [commandRunning, setCommandRunning] = useState(false);
  const [commandStatus, setCommandStatus] = useState('');
  const [aiResult, setAiResult] = useState<EditorAIResultState | null>(null);
  const [undoSnapshot, setUndoSnapshot] = useState<Note | null>(null);

  // Inline Web Photo Picker state
  const [photoPickerOpen, setPhotoPickerOpen] = useState(false);
  const [photoQuery, setPhotoQuery] = useState('');
  const [photoResults, setPhotoResults] = useState<WebImageCandidate[]>([]);
  const [photoLoading, setPhotoLoading] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [attachingPhotoId, setAttachingPhotoId] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const commandInputRef = useRef<HTMLInputElement>(null);
  const commandAbortRef = useRef<AbortController | null>(null);
  const photoAbortRef = useRef<AbortController | null>(null);
  const imgRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    commandAbortRef.current?.abort();
    photoAbortRef.current?.abort();
    setAiPreview(null);
    setShowColors(false);
    setShowLabels(false);
    setShowExport(false);
    setShowReminder(false);
    setCommandOpen(false);
    setCommandPrompt('');
    setCommandRunning(false);
    setCommandStatus('');
    setAiResult(null);
    setUndoSnapshot(null);
    setPhotoPickerOpen(false);
    setPhotoQuery('');
    setPhotoResults([]);
    setPhotoLoading(false);
    setPhotoError(null);
    setAttachingPhotoId(null);
  }, [note?.id]);

  useEffect(() => {
    if (!note) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((open) => {
          const next = !open;
          if (next) {
            setTimeout(() => commandInputRef.current?.focus(), 0);
          }
          return next;
        });
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [note]);

  useEffect(() => {
    return () => {
      commandAbortRef.current?.abort();
      photoAbortRef.current?.abort();
    };
  }, []);

  if (!note) return null;

  const sizeMeta = getTextSizeMeta(note.textSize);

  const patch = (partial: Partial<Note>) => {
    onUpdate({
      ...note,
      ...partial,
      updatedAt: new Date().toISOString(),
      syncStatus: 'local',
    });
  };

  const wrapSelection = (before: string, after = before, placeholder = 'text') => {
    const el = textareaRef.current;
    if (!el || note.isChecklist) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = note.content.slice(start, end) || placeholder;
    const next = `${note.content.slice(0, start)}${before}${selected}${after}${note.content.slice(end)}`;
    patch({ content: next });
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + before.length, start + before.length + selected.length);
    }, 0);
  };

  const insertLinePrefix = (prefix: string) => {
    const el = textareaRef.current;
    if (!el || note.isChecklist) return;
    const start = el.selectionStart;
    const lineStart = note.content.lastIndexOf('\n', start - 1) + 1;
    const next = `${note.content.slice(0, lineStart)}${prefix}${note.content.slice(lineStart)}`;
    patch({ content: next });
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length);
    }, 0);
  };

  const handleApplyTextColor = (color: NoteTextColor) => {
    const el = textareaRef.current;
    const hasSelection = !note.isChecklist && el && el.selectionEnd > el.selectionStart;
    if (hasSelection && el) {
      if (color === 'default') {
        const start = el.selectionStart;
        const end = el.selectionEnd;
        const cleaned = note.content
          .slice(start, end)
          .replace(/\{color:[a-zA-Z]+\}([\s\S]*?)\{\/color\}/g, '$1');
        patch({ content: `${note.content.slice(0, start)}${cleaned}${note.content.slice(end)}` });
        return;
      }
      wrapSelection(`{color:${color}}`, '{/color}', 'colored text');
      if (mode === 'edit' && window.innerWidth >= 768) {
        setMode('split');
      }
      return;
    }
    patch({ textColor: color === 'default' ? undefined : color });
    onNotify(
      color === 'default' ? 'Reset note text color.' : `Set note text color to ${color}.`,
      'success'
    );
  };

  const handleApplyHighlight = (color: HighlightColor) => {
    const el = textareaRef.current;
    if (!el || note.isChecklist) return;
    const before = color === 'yellow' ? '==' : `{bg:${color}}`;
    const after = color === 'yellow' ? '==' : '{/bg}';
    wrapSelection(before, after, 'highlighted text');
    if (mode === 'edit' && window.innerWidth >= 768) {
      setMode('split');
    }
  };

  const handleToggleChecklistMode = () => {
    if (!note.isChecklist) {
      const items: ChecklistItem[] = note.content
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .map((l) => ({
          id: createId('chk'),
          text: l.replace(/^\s*-\s*\[[ xX]\]\s*/, '').trim(),
          checked: /^\s*-\s*\[[xX]\]/.test(l),
        }));
      patch({
        isChecklist: true,
        checklistItems: items.length > 0 ? items : [{ id: createId('chk'), text: '', checked: false }],
      });
    } else {
      const md = note.checklistItems.map((i) => `- [${i.checked ? 'x' : ' '}] ${i.text}`).join('\n');
      patch({ isChecklist: false, content: md });
    }
  };

  const runAI = async (kind: TransformKind, label: string) => {
    setAiLoading(kind);
    try {
      const result = await onAITransform(note, kind);
      if (result) setAiPreview({ label, text: result });
    } finally {
      setAiLoading(null);
    }
  };

  const runAISuggest = async () => {
    setAiLoading('suggest');
    try {
      const snapshot = cloneNoteSnapshot(note);
      const result = await onAISuggest(note);
      if (result) {
        setUndoSnapshot(snapshot);
        patch({
          title: result.title || note.title,
          labels: Array.from(new Set([...note.labels, ...result.labels])),
          color: result.color || note.color,
        });
        setAiResult({
          id: createId('edai'),
          reply: 'Updated title, labels, and card color.',
          actions: [
            {
              id: createId('act'),
              tool: 'manage_note_meta',
              status: 'completed',
              noteId: note.id,
              noteTitle: result.title || note.title,
              summary: `Color → ${result.color || note.color}`,
              detail: result.labels.length ? `+${result.labels.join(', ')}` : undefined,
            },
          ],
          canUndoNote: true,
          noteUndone: false,
        });
      }
    } finally {
      setAiLoading(null);
    }
  };

  const runWebPhotoSearch = async (rawQuery: string) => {
    const cleaned = rawQuery.trim();
    if (!cleaned) return;
    photoAbortRef.current?.abort();
    const controller = new AbortController();
    photoAbortRef.current = controller;
    setPhotoPickerOpen(true);
    setPhotoQuery(cleaned);
    setPhotoLoading(true);
    setPhotoError(null);
    try {
      const res = await searchWebImages(cleaned, 8, controller.signal);
      if (controller.signal.aborted) return;
      setPhotoResults(res.results);
      setPhotoError(res.error ?? null);
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setPhotoError((err as Error)?.message || 'Could not search photos right now.');
      }
    } finally {
      if (!controller.signal.aborted) setPhotoLoading(false);
    }
  };

  const handleTogglePhotoPicker = () => {
    if (photoPickerOpen) {
      setPhotoPickerOpen(false);
      return;
    }
    setPhotoPickerOpen(true);
    const defaultQuery = photoQuery.trim() || note.title.trim();
    if (defaultQuery && photoResults.length === 0) {
      void runWebPhotoSearch(defaultQuery);
    } else if (!photoQuery && defaultQuery) {
      setPhotoQuery(defaultQuery);
    }
  };

  const handleAttachWebPhoto = async (candidate: WebImageCandidate) => {
    setAttachingPhotoId(candidate.id);
    try {
      const file = await downloadWebImageAsFile(candidate);
      await onAddAttachments(note.id, [file]);
      onNotify(`Attached “${candidate.title}” to this note.`, 'success');
    } catch (err) {
      onNotify((err as Error)?.message || 'Could not attach selected photo.', 'error');
    } finally {
      setAttachingPhotoId(null);
    }
  };

  const handleToggleCommandBar = () => {
    setCommandOpen((open) => {
      const next = !open;
      if (next) setTimeout(() => commandInputRef.current?.focus(), 0);
      return next;
    });
  };

  const handleRunCommand = async () => {
    const query = commandPrompt.trim();
    if (!query || commandRunning) return;
    if (!creds) {
      onNotify('Add an AI key in Vault & Keys to run editor commands.', 'info');
      onOpenVault?.('keys');
      return;
    }

    commandAbortRef.current?.abort();
    const controller = new AbortController();
    commandAbortRef.current = controller;

    const snapshot = cloneNoteSnapshot(note);
    setCommandRunning(true);
    setCommandStatus('Thinking...');
    setAiResult(null);

    try {
      const relevantMemories = selectRelevantMemories(memories, query, 12);
      const longTermMemoryContext = formatMemoriesForPrompt(relevantMemories);
      const systemPrompt = buildZNoteSystemPrompt({
        notesContext: buildNotesContext([note], 10000),
        noteIndex: '',
        totalNotes: allNotes.length,
        retrievedCount: 1,
        longTermMemoryContext,
        activeNoteTitle: note.title || 'Untitled note',
        activeNoteId: note.id,
        editorMode: true,
        availableLabels: allLabels,
        latestUserMessage: query,
      });

      const scopedNotes = [note, ...allNotes.filter((n) => n.id !== note.id)];
      let noteMutated = false;

      const agentRes = await runZNoteAgent({
        creds,
        systemPrompt,
        history: [],
        userQuery: query,
        notes: scopedNotes,
        memories,
        signal: controller.signal,
        callbacks: {
          persistNote: async (updatedNote) => {
            if (updatedNote.id === note.id) {
              noteMutated = true;
              if (
                mode === 'edit' &&
                window.innerWidth >= 768 &&
                (/\{color:[a-zA-Z]+\}/.test(updatedNote.content) ||
                  /\{bg:[a-zA-Z]+\}/.test(updatedNote.content) ||
                  /==[^=]+==/.test(updatedNote.content))
              ) {
                setMode('split');
              }
            }
            onUpdate(updatedNote);
          },
          saveMemory: onSaveMemory,
          deleteMemory: onDeleteMemory,
          onStatus: (label) => setCommandStatus(label),
          onImageResults: (imgQuery, images) => {
            setPhotoPickerOpen(true);
            setPhotoQuery(imgQuery);
            setPhotoResults(images);
            setPhotoLoading(false);
            setPhotoError(images.length === 0 ? 'No photos found. Try a shorter English query.' : null);
          },
        },
      });

      if (controller.signal.aborted) return;

      const finalActions = [...agentRes.actions];
      const alreadyRemembered = finalActions.some((a) => a.tool === 'remember_fact');
      if (!alreadyRemembered && hasMemorySignal(query, [])) {
        try {
          const candidates = await extractMemoriesFromMessages(
            creds,
            [
              { id: 'u', role: 'user', content: query, createdAt: new Date().toISOString() },
              { id: 'a', role: 'assistant', content: agentRes.reply, createdAt: new Date().toISOString() },
            ],
            memories,
            controller.signal
          );
          for (const candidate of candidates) {
            const saved = await onSaveMemory({
              category: candidate.category,
              content: candidate.content,
              source: 'auto',
            });
            finalActions.push({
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
          }
        } catch {
          // Non-fatal background memory extraction
        }
      }

      if (noteMutated) {
        setUndoSnapshot(snapshot);
      }
      setAiResult({
        id: createId('edai'),
        reply: agentRes.reply,
        actions: finalActions,
        canUndoNote: noteMutated,
        noteUndone: false,
      });
      setCommandPrompt('');
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setAiResult({
        id: createId('edai'),
        reply: '',
        actions: [],
        canUndoNote: false,
        noteUndone: false,
        error: (err as Error)?.message || 'AI command failed.',
      });
    } finally {
      if (!controller.signal.aborted) {
        setCommandRunning(false);
        setCommandStatus('');
      }
    }
  };

  const handleUndoNoteEdit = () => {
    if (!undoSnapshot) return;
    onUpdate({
      ...undoSnapshot,
      updatedAt: new Date().toISOString(),
      syncStatus: 'local',
    });
    setAiResult((prev) => (prev ? { ...prev, noteUndone: true } : prev));
    setUndoSnapshot(null);
    onNotify('Reverted note changes.', 'info');
  };

  const handleUndoMemoryAction = async (action: ChatActionRecord) => {
    const snap = action.undoSnapshot;
    if (!snap) return;
    if (snap.kind === 'memory_created' && action.memoryId) {
      await onDeleteMemory(action.memoryId);
    } else if (snap.kind === 'memory_updated' || snap.kind === 'memory_deleted') {
      await onRestoreMemory(snap.previousMemory);
    }
    setAiResult((prev) =>
      prev
        ? {
            ...prev,
            actions: prev.actions.map((a) =>
              a.id === action.id ? { ...a, status: 'undone' } : a
            ),
          }
        : prev
    );
    onNotify('Reverted memory change.', 'info');
  };

  const toggleLabel = (lbl: string) => {
    const next = note.labels.includes(lbl)
      ? note.labels.filter((x) => x !== lbl)
      : [...note.labels, lbl];
    patch({ labels: next });
  };

  const editorTopSlot = (
    <>
      {aiResult && (
        <NoteEditorAIResultStrip
          result={aiResult}
          onUndoNote={handleUndoNoteEdit}
          onUndoMemoryAction={(act) => void handleUndoMemoryAction(act)}
          onDismiss={() => setAiResult(null)}
        />
      )}
      {photoPickerOpen && (
        <NoteWebPhotoPicker
          query={photoQuery}
          results={photoResults}
          loading={photoLoading}
          error={photoError}
          attachingId={attachingPhotoId}
          onQueryChange={setPhotoQuery}
          onSearch={(q) => void runWebPhotoSearch(q)}
          onSelect={(candidate) => void handleAttachWebPhoto(candidate)}
          onClose={() => setPhotoPickerOpen(false)}
        />
      )}
    </>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-3 sm:p-6 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={async (e) => {
          e.preventDefault();
          setIsDragging(false);
          if (e.dataTransfer.files?.length) {
            await onAddAttachments(note.id, Array.from(e.dataTransfer.files));
          }
        }}
        className={`relative flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border shadow-2xl ${getNoteColorClass(
          note.color
        )} ${isDragging ? 'ring-2 ring-teal-500' : ''}`}
      >
        <input
          ref={imgRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={async (e) => {
            if (e.target.files?.length) await onAddAttachments(note.id, Array.from(e.target.files));
            e.target.value = '';
          }}
        />
        <input
          ref={fileRef}
          type="file"
          multiple
          className="hidden"
          onChange={async (e) => {
            if (e.target.files?.length) await onAddAttachments(note.id, Array.from(e.target.files));
            e.target.value = '';
          }}
        />

        <div className="flex items-center gap-3 border-b border-slate-900/[0.07] px-5 py-3.5 dark:border-cyan-300/15">
          <input
            type="text"
            dir="auto"
            value={note.title}
            onChange={(e) => patch({ title: e.target.value })}
            placeholder="Untitled note"
            className="flex-1 bg-transparent text-xl font-semibold tracking-tight text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-sky-50 dark:placeholder:text-sky-300/40"
          />

          <div className="flex items-center gap-1 rounded-lg bg-slate-900/[0.05] p-0.5 dark:bg-white/[0.07]">
            {(['edit', 'split', 'preview'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize cove-transition whitespace-nowrap ${
                  mode === m
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-cyan-400/20 dark:text-teal-200'
                    : 'text-slate-600 hover:text-slate-900 dark:text-sky-200/70 dark:hover:text-white'
                } ${m === 'split' ? 'hidden md:inline-flex' : ''}`}
              >
                {m}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => patch({ isPinned: !note.isPinned })}
            title={note.isPinned ? 'Unpin' : 'Pin'}
            className={`rounded-lg p-1.5 cove-transition ${
              note.isPinned
                ? 'bg-teal-600/12 text-teal-700 dark:bg-teal-400/15 dark:text-teal-300'
                : 'text-slate-500 hover:bg-slate-900/5 dark:text-sky-200/70 dark:hover:bg-white/10'
            }`}
          >
            <Pin className={`h-4 w-4 ${note.isPinned ? 'fill-current' : ''}`} />
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close editor"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-900/5 hover:text-slate-900 dark:text-sky-200/75 dark:hover:bg-white/10 dark:hover:text-white"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        <NoteEditorToolbar
          note={note}
          isDark={isDark}
          mode={mode}
          aiLoading={aiLoading}
          aiReady={aiReady}
          commandOpen={commandOpen}
          photoPickerOpen={photoPickerOpen}
          onWrapSelection={wrapSelection}
          onInsertLinePrefix={insertLinePrefix}
          onTextSizeChange={(textSize) => patch({ textSize })}
          onApplyTextColor={handleApplyTextColor}
          onApplyHighlight={handleApplyHighlight}
          onAITransform={runAI}
          onAISuggest={runAISuggest}
          onToggleCommandBar={handleToggleCommandBar}
          onTogglePhotoPicker={handleTogglePhotoPicker}
        />

        <NoteEditorAICommandBar
          open={commandOpen}
          prompt={commandPrompt}
          running={commandRunning}
          statusLabel={commandStatus}
          aiReady={aiReady}
          inputRef={commandInputRef}
          onPromptChange={setCommandPrompt}
          onSubmit={() => void handleRunCommand()}
          onStop={() => {
            commandAbortRef.current?.abort();
            setCommandRunning(false);
            setCommandStatus('');
          }}
          onOpenVault={onOpenVault ? () => onOpenVault('keys') : undefined}
          onClose={() => setCommandOpen(false)}
        />

        <NoteEditorBody
          note={note}
          mode={mode}
          editorClass={sizeMeta.editorClass}
          textareaRef={textareaRef}
          aiPreview={aiPreview}
          topSlot={editorTopSlot}
          onPatch={patch}
          onToggleLabel={toggleLabel}
          onRemoveAttachment={(attachmentId) =>
            onRemoveAttachment(note.id, attachmentId)
          }
          onDismissAiPreview={() => setAiPreview(null)}
          onNotify={onNotify}
        />

        <NoteEditorFooter
          note={note}
          isDark={isDark}
          allLabels={allLabels}
          labelDraft={labelDraft}
          showColors={showColors}
          showLabels={showLabels}
          showReminder={showReminder}
          showExport={showExport}
          imgRef={imgRef}
          fileRef={fileRef}
          setLabelDraft={setLabelDraft}
          setShowColors={setShowColors}
          setShowLabels={setShowLabels}
          setShowReminder={setShowReminder}
          setShowExport={setShowExport}
          onPatch={patch}
          onToggleLabel={toggleLabel}
          onToggleChecklistMode={handleToggleChecklistMode}
          onTrash={() => {
            onTrash(note);
            onClose();
          }}
          onClose={onClose}
          onNotify={onNotify}
        />
      </div>
    </div>
  );
};
