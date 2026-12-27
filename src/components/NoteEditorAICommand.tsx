import type { RefObject } from 'react';
import {
  ArrowUp,
  Brain,
  Loader2,
  RotateCcw,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import type { ChatActionRecord } from '../types';
import { MarkdownView } from './MarkdownView';

interface NoteEditorAICommandBarProps {
  open: boolean;
  prompt: string;
  running: boolean;
  statusLabel: string;
  aiReady: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onPromptChange: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  onOpenVault?: () => void;
  onClose: () => void;
}

export function NoteEditorAICommandBar({
  open,
  prompt,
  running,
  statusLabel,
  aiReady,
  inputRef,
  onPromptChange,
  onSubmit,
  onStop,
  onOpenVault,
  onClose,
}: NoteEditorAICommandBarProps) {
  if (!open) return null;

  return (
    <div className="border-b border-slate-900/[0.06] bg-teal-600/[0.04] px-4 py-2.5 dark:border-cyan-300/15 dark:bg-cyan-400/[0.06]">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
        className="flex items-center gap-2"
      >
        <div className="relative flex-1">
          <Sparkles className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-teal-600 dark:text-cyan-300" />
          <input
            ref={inputRef}
            type="text"
            dir="auto"
            value={prompt}
            disabled={running}
            onChange={(e) => onPromptChange(e.target.value)}
            placeholder={
              aiReady
                ? 'Tell AI to edit, color card or text, highlight, tag, research, or find a photo...'
                : 'Add an AI key in Vault & Keys to run commands...'
            }
            className="w-full rounded-lg border border-teal-600/25 bg-white/90 py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-teal-500 focus:outline-none disabled:opacity-65 dark:border-cyan-300/25 dark:bg-[#051024]/90 dark:text-sky-50 dark:placeholder:text-sky-300/45"
          />
        </div>
        {!aiReady && onOpenVault ? (
          <button
            type="button"
            onClick={onOpenVault}
            className="cove-accent-btn rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0"
          >
            Add Key
          </button>
        ) : running ? (
          <button
            type="button"
            onClick={onStop}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-500/20 dark:border-rose-300/30 dark:text-rose-200 whitespace-nowrap shrink-0"
          >
            <Square className="h-3 w-3 fill-current" />
            <span>Stop</span>
          </button>
        ) : (
          <button
            type="submit"
            disabled={!prompt.trim()}
            className="cove-accent-btn inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-45 whitespace-nowrap shrink-0"
          >
            <ArrowUp className="h-3.5 w-3.5" />
            <span>Run</span>
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close AI command bar"
          className="rounded-lg p-1 text-slate-500 hover:bg-slate-900/5 hover:text-slate-900 dark:text-sky-200/70 dark:hover:bg-white/10 dark:hover:text-white shrink-0"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </form>
      {running && (
        <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-teal-700 dark:text-cyan-200/85">
          <Loader2 className="h-3 w-3 animate-spin" />
          <span>{statusLabel || 'Working on this note...'}</span>
        </div>
      )}
    </div>
  );
}

export interface EditorAIResultState {
  id: string;
  reply: string;
  actions: ChatActionRecord[];
  canUndoNote: boolean;
  noteUndone: boolean;
  error?: string;
}

interface NoteEditorAIResultStripProps {
  result: EditorAIResultState;
  onUndoNote: () => void;
  onUndoMemoryAction: (action: ChatActionRecord) => void;
  onDismiss: () => void;
}

export function NoteEditorAIResultStrip({
  result,
  onUndoNote,
  onUndoMemoryAction,
  onDismiss,
}: NoteEditorAIResultStripProps) {
  const noteSummaries = result.actions
    .filter((a) => a.tool === 'update_note' || a.tool === 'manage_note_meta' || a.tool === 'search_web_images')
    .map((a) => (a.detail ? `${a.summary} (${a.detail})` : a.summary));
  const memoryActions = result.actions.filter(
    (a) => a.tool === 'remember_fact' || a.tool === 'forget_memory'
  );

  return (
    <div
      className={`mb-4 rounded-xl border p-3 text-xs ${
        result.error
          ? 'border-rose-500/30 bg-rose-500/[0.06] text-rose-800 dark:border-rose-300/30 dark:bg-rose-500/10 dark:text-rose-200'
          : 'border-teal-500/25 bg-teal-500/[0.06] text-slate-800 dark:border-teal-300/25 dark:bg-teal-400/[0.08] dark:text-sky-100'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          {result.error ? (
            <p dir="auto" className="leading-relaxed">
              {result.error}
            </p>
          ) : (
            <MarkdownView
              content={result.reply}
              sizeClass="text-xs leading-relaxed"
              compact
            />
          )}
          {noteSummaries.length > 0 && (
            <p className="text-[11px] text-slate-600 dark:text-sky-200/75">
              {noteSummaries.join(' · ')}
            </p>
          )}
          {memoryActions.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-[11px] text-teal-800 dark:text-teal-200">
              {memoryActions.map((act) => (
                <span key={act.id} className="inline-flex items-center gap-1.5">
                  <Brain className="h-3 w-3 shrink-0" />
                  <span className="truncate max-w-[260px]">
                    {act.status === 'undone' ? 'Undone' : act.summary}
                    {act.detail ? ` · ${act.detail}` : ''}
                  </span>
                  {act.status !== 'undone' && act.undoSnapshot && (
                    <button
                      type="button"
                      onClick={() => onUndoMemoryAction(act)}
                      className="underline underline-offset-2 hover:opacity-80 whitespace-nowrap"
                    >
                      Undo
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {result.canUndoNote && !result.noteUndone && (
            <button
              type="button"
              onClick={onUndoNote}
              className="inline-flex items-center gap-1 rounded-md border border-slate-900/15 bg-white/80 px-2.5 py-1 text-[11px] font-medium text-slate-800 hover:bg-white dark:border-cyan-300/25 dark:bg-white/10 dark:text-sky-100 dark:hover:bg-white/15 whitespace-nowrap"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Undo</span>
            </button>
          )}
          {result.noteUndone && (
            <span className="text-[11px] text-slate-500 dark:text-sky-300/65 whitespace-nowrap">
              Reverted
            </span>
          )}
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss AI status"
            className="rounded-md p-1 text-slate-500 hover:bg-slate-900/5 hover:text-slate-900 dark:text-sky-200/70 dark:hover:bg-white/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
