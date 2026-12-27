import { Fragment, useEffect, useRef, useState, type RefObject } from 'react';
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FilePenLine,
  FilePlus2,
  Globe,
  Loader2,
  Minimize2,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Tag,
  Trash2,
} from 'lucide-react';
import { isSafeUrl, type ChatActionRecord, type ChatMessage, type Note } from '../types';
import { MarkdownView } from './MarkdownView';

interface AIChatPanelProps {
  notes: Note[];
  activeNote: Note | null;
  activeLabelFilter?: string;
  messages: ChatMessage[];
  summarizedCount: number;
  sessionSummary: string;
  isCompacting: boolean;
  chatPhase: 'idle' | 'searching' | 'thinking';
  statusLabel: string;
  streaming: boolean;
  scope: 'all' | 'current' | 'label';
  input: string;
  endRef: RefObject<HTMLDivElement | null>;
  onScopeChange: (scope: 'all' | 'current' | 'label') => void;
  onCompactNow: () => void;
  onOpenMemoryTab: () => void;
  onClearSession: () => void;
  onJumpToNote: (noteId: string) => void;
  onUndoAction: (messageId: string, action: ChatActionRecord) => void;
  onConfirmTrash: (messageId: string, action: ChatActionRecord) => void;
  onCancelTrash: (messageId: string, action: ChatActionRecord) => void;
  onSend: (prompt?: string) => void;
  onStop: () => void;
  onInputChange: (input: string) => void;
}

const EXAMPLE_PROMPTS = [
  'Research the latest AI model releases and save a summary note',
  'Remember that I prefer concise bullet points in my notes',
  'Create a weekend checklist for groceries and deep work',
  'Find any old note related to a forgotten idea',
];

function ActionIcon({ tool }: { tool: ChatActionRecord['tool'] }) {
  if (tool === 'create_note') return <FilePlus2 className="h-3.5 w-3.5 shrink-0" />;
  if (tool === 'update_note') return <FilePenLine className="h-3.5 w-3.5 shrink-0" />;
  if (tool === 'manage_note_meta') return <Tag className="h-3.5 w-3.5 shrink-0" />;
  if (tool === 'request_trash_note') return <Trash2 className="h-3.5 w-3.5 shrink-0" />;
  if (tool === 'remember_fact' || tool === 'forget_memory') {
    return <Brain className="h-3.5 w-3.5 shrink-0" />;
  }
  return <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />;
}

export function AIChatPanel({
  notes,
  activeNote,
  activeLabelFilter,
  messages,
  summarizedCount,
  sessionSummary,
  isCompacting,
  chatPhase,
  statusLabel,
  streaming,
  scope,
  input,
  endRef,
  onScopeChange,
  onCompactNow,
  onOpenMemoryTab,
  onClearSession,
  onJumpToNote,
  onUndoAction,
  onConfirmTrash,
  onCancelTrash,
  onSend,
  onStop,
  onInputChange,
}: AIChatPanelProps) {
  const activeNotesCount = notes.filter((note) => !note.isTrashed).length;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [summaryExpanded, setSummaryExpanded] = useState(false);

  const uncompactedCount = Math.max(0, messages.length - summarizedCount);
  const canCompactManually = !streaming && !isCompacting && uncompactedCount >= 12;

  // Auto-grow textarea without showing browser scroll arrows on single-line input
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(el.scrollHeight, 120);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > 120 ? 'auto' : 'hidden';
  }, [input]);

  const dividerIndex =
    summarizedCount > 0 && summarizedCount < messages.length && sessionSummary.trim()
      ? summarizedCount
      : -1;

  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-900/[0.06] px-3 py-2 text-xs dark:border-cyan-300/12">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-slate-500 dark:text-sky-200/60">Scope:</span>
          <select
            value={scope}
            onChange={(event) =>
              onScopeChange(event.target.value as 'all' | 'current' | 'label')
            }
            className="min-w-0 rounded-md border border-slate-200 bg-white/70 px-1.5 py-0.5 text-xs text-slate-800 dark:border-sky-300/20 dark:bg-[#061327] dark:text-sky-100"
          >
            <option value="all">All notes ({activeNotesCount})</option>
            {activeNote && <option value="current">Current note</option>}
            {activeLabelFilter && <option value="label">Label: {activeLabelFilter}</option>}
          </select>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {isCompacting ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-teal-700 dark:text-cyan-300">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>Compacting</span>
            </span>
          ) : canCompactManually ? (
            <button
              type="button"
              onClick={onCompactNow}
              title="Compact earlier messages into session summary"
              className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700 hover:text-teal-900 dark:text-cyan-300 dark:hover:text-teal-200"
            >
              <Minimize2 className="h-3 w-3" />
              <span>Compact</span>
            </button>
          ) : null}

          {messages.length > 0 && (
            <button
              type="button"
              onClick={onClearSession}
              className="inline-flex shrink-0 items-center gap-1 text-slate-400 hover:text-slate-700 dark:hover:text-white"
              title="Reset current chat (keeps long-term memory)"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Clear</span>
            </button>
          )}
        </div>
      </div>

      <div className="cove-scroll min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {messages.length === 0 ? (
          <div className="space-y-4 pt-2">
            <div className="rounded-2xl border border-teal-500/20 bg-gradient-to-br from-sky-50/90 to-teal-50/80 p-4 dark:border-cyan-300/20 dark:from-[#0A2546]/70 dark:to-[#0C3A52]/60">
              <div className="flex items-center gap-2 text-teal-700 dark:text-cyan-300">
                <Sparkles className="h-4 w-4" />
                <span className="font-display text-sm font-semibold">Hi Zidan, I&apos;m Z-Note</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-sky-100/80">
                I can create and edit your notes directly, search your notebook by meaning, research the live web, and remember your preferences across sessions.
              </p>
            </div>

            <div className="space-y-2">
              <p className="text-[11.5px] font-medium text-slate-500 dark:text-sky-200/65">
                Try asking
              </p>
              {EXAMPLE_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => onSend(prompt)}
                  className="block w-full rounded-xl border border-slate-900/[0.08] bg-white/60 px-3 py-2.5 text-left text-xs text-slate-700 hover:bg-white dark:border-cyan-300/18 dark:bg-white/[0.05] dark:text-sky-100 dark:hover:bg-cyan-400/12 cove-transition"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((message, index) => {
            const safeWebSources = (message.webSources ?? []).filter((w) => isSafeUrl(w.url));
            const showCompactionDivider = index === dividerIndex;

            return (
              <Fragment key={message.id}>
                {showCompactionDivider && (
                  <div className="py-1">
                    <button
                      type="button"
                      onClick={() => setSummaryExpanded((v) => !v)}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-500/20 bg-sky-50/70 px-2.5 py-1.5 text-[11px] font-medium text-sky-800 hover:bg-sky-50 dark:border-sky-300/20 dark:bg-[#082240]/60 dark:text-sky-200 cove-transition"
                    >
                      <Minimize2 className="h-3 w-3 shrink-0" />
                      <span>{summarizedCount} earlier messages compacted</span>
                      {summaryExpanded ? (
                        <ChevronUp className="h-3 w-3 shrink-0" />
                      ) : (
                        <ChevronDown className="h-3 w-3 shrink-0" />
                      )}
                    </button>
                    {summaryExpanded && (
                      <div className="mt-1.5 rounded-xl border border-sky-500/15 bg-white/75 p-2.5 text-[11.5px] leading-relaxed text-slate-600 dark:border-sky-300/15 dark:bg-[#061830]/75 dark:text-sky-100/80">
                        <p dir="auto" className="whitespace-pre-wrap">
                          {sessionSummary}
                        </p>
                      </div>
                    )}
                  </div>
                )}

                <div
                  className={
                    message.role === 'user'
                      ? 'ml-8 rounded-2xl rounded-br-sm bg-teal-600/12 px-3.5 py-2.5 text-sm text-slate-900 dark:bg-cyan-400/16 dark:text-sky-50'
                      : `rounded-2xl border px-3.5 py-2.5 text-sm ${
                          message.error
                            ? 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-400/35 dark:bg-rose-950/50 dark:text-rose-200'
                            : 'border-slate-900/[0.07] bg-white/70 dark:border-cyan-300/15 dark:bg-[#071934]/65'
                        }`
                  }
                >
                  {message.role === 'user' ? (
                    <p dir="auto" className="whitespace-pre-wrap break-words">
                      {message.content}
                    </p>
                  ) : (
                    <>
                      {message.content ? (
                        <MarkdownView content={message.content} sizeClass="text-[13.5px] leading-relaxed" />
                      ) : (
                        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-sky-200/75">
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-teal-600 dark:text-cyan-300" />
                          <span className="truncate">
                            {statusLabel ||
                              (chatPhase === 'searching' ? 'Searching your notebook...' : 'Thinking...')}
                          </span>
                        </div>
                      )}

                      {/* Inline note & memory action cards */}
                      {message.actions && message.actions.length > 0 && (
                        <div className="mt-2.5 space-y-1.5">
                          {message.actions.map((action) => {
                            const isPendingTrash = action.status === 'pending_confirm';
                            const isMemoryAction =
                              action.tool === 'remember_fact' || action.tool === 'forget_memory';
                            const isUndone = action.status === 'undone';
                            const isCancelled = action.status === 'cancelled';

                            return (
                              <div
                                key={action.id}
                                className={`rounded-xl border px-2.5 py-2 text-xs ${
                                  isPendingTrash
                                    ? 'border-amber-400/50 bg-amber-50/90 text-amber-950 dark:border-amber-400/35 dark:bg-amber-950/40 dark:text-amber-100'
                                    : isUndone || isCancelled
                                      ? 'border-slate-900/[0.08] bg-slate-900/[0.03] text-slate-500 dark:border-sky-300/12 dark:bg-white/[0.03] dark:text-sky-200/55'
                                      : isMemoryAction
                                        ? 'border-sky-500/25 bg-sky-50/75 text-sky-950 dark:border-sky-300/25 dark:bg-sky-500/10 dark:text-sky-50'
                                        : 'border-teal-500/25 bg-teal-50/75 text-teal-950 dark:border-cyan-300/25 dark:bg-cyan-500/10 dark:text-sky-50'
                                }`}
                              >
                                <div className="flex items-start gap-2">
                                  <span
                                    className={`mt-0.5 ${
                                      isPendingTrash
                                        ? 'text-amber-600 dark:text-amber-300'
                                        : isUndone || isCancelled
                                          ? 'text-slate-400 dark:text-sky-300/40'
                                          : isMemoryAction
                                            ? 'text-sky-700 dark:text-sky-300'
                                            : 'text-teal-700 dark:text-cyan-300'
                                    }`}
                                  >
                                    <ActionIcon tool={action.tool} />
                                  </span>
                                  <div className="min-w-0 flex-1">
                                    <p dir="auto" className="font-medium leading-snug">
                                      {action.summary}
                                      {action.noteTitle ? `: “${action.noteTitle}”` : ''}
                                    </p>
                                    {action.detail && (
                                      <p dir="auto" className="mt-0.5 text-[11px] opacity-80">
                                        {action.detail}
                                      </p>
                                    )}
                                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                                      {isPendingTrash ? (
                                        <>
                                          <button
                                            type="button"
                                            onClick={() => onConfirmTrash(message.id, action)}
                                            className="rounded-md bg-rose-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-rose-700"
                                          >
                                            Move to Trash
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => onCancelTrash(message.id, action)}
                                            className="rounded-md border border-slate-300 bg-white/80 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-white dark:border-white/20 dark:bg-white/10 dark:text-sky-100"
                                          >
                                            Cancel
                                          </button>
                                        </>
                                      ) : isUndone ? (
                                        <span className="text-[11px] italic">Undone</span>
                                      ) : isCancelled ? (
                                        <span className="text-[11px] italic">Cancelled</span>
                                      ) : (
                                        <>
                                          {isMemoryAction && (
                                            <button
                                              type="button"
                                              onClick={onOpenMemoryTab}
                                              className="font-medium text-sky-700 underline decoration-sky-500/40 underline-offset-2 hover:text-sky-900 dark:text-sky-300 dark:hover:text-cyan-200"
                                            >
                                              View
                                            </button>
                                          )}
                                          {action.noteId && action.tool !== 'request_trash_note' && (
                                            <button
                                              type="button"
                                              onClick={() => onJumpToNote(action.noteId!)}
                                              className="font-medium text-teal-700 underline decoration-teal-500/40 underline-offset-2 hover:text-teal-900 dark:text-cyan-300 dark:hover:text-teal-200"
                                            >
                                              Open
                                            </button>
                                          )}
                                          {action.undoSnapshot && (action.noteId || action.memoryId) && (
                                            <button
                                              type="button"
                                              onClick={() => onUndoAction(message.id, action)}
                                              className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-slate-900 dark:text-sky-200/80 dark:hover:text-white"
                                            >
                                              <RotateCcw className="h-3 w-3" />
                                              Undo
                                            </button>
                                          )}
                                        </>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}

                  {message.citations && message.citations.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-slate-900/[0.06] pt-2 text-[11px] dark:border-cyan-300/12">
                      <span className="text-slate-400 dark:text-sky-300/55">Notes:</span>
                      {message.citations.map((citation) => (
                        <button
                          key={citation.noteId}
                          type="button"
                          onClick={() => onJumpToNote(citation.noteId)}
                          className="font-medium text-teal-700 underline decoration-teal-500/40 underline-offset-2 hover:text-teal-900 dark:text-cyan-300 dark:hover:text-teal-200"
                        >
                          {citation.title}
                        </button>
                      ))}
                    </div>
                  )}

                  {safeWebSources.length > 0 && (
                    <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-slate-900/[0.06] pt-2 text-[11px] dark:border-cyan-300/12">
                      <span className="inline-flex items-center gap-1 text-slate-400 dark:text-sky-300/55">
                        <Globe className="h-3 w-3" />
                        Web:
                      </span>
                      {safeWebSources.slice(0, 6).map((source) => (
                        <a
                          key={source.url}
                          href={source.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex max-w-full items-center gap-1 truncate font-medium text-sky-700 underline decoration-sky-500/40 underline-offset-2 hover:text-sky-900 dark:text-sky-300 dark:hover:text-cyan-200"
                          title={source.title}
                        >
                          <span className="max-w-[160px] truncate">{source.title}</span>
                          <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              </Fragment>
            );
          })
        )}
        <div ref={endRef} />
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSend();
        }}
        className="shrink-0 border-t border-slate-900/[0.07] p-3 dark:border-cyan-300/15"
      >
        <div className="flex items-end gap-2 rounded-xl border border-slate-200 bg-white/85 px-3 py-2 dark:border-cyan-300/20 dark:bg-[#051024]/75">
          <textarea
            ref={textareaRef}
            rows={1}
            dir="auto"
            value={input}
            onChange={(event) => onInputChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                onSend();
              }
            }}
            placeholder="Ask Z-Note or say “remember...”"
            className="cove-scroll max-h-[120px] min-h-[24px] flex-1 resize-none overflow-y-hidden bg-transparent text-sm leading-6 text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-sky-50 dark:placeholder:text-sky-300/45"
          />
          {streaming ? (
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop generating"
              className="shrink-0 rounded-lg bg-rose-600 p-1.5 text-white hover:bg-rose-700"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              aria-label="Send message"
              className="cove-accent-btn shrink-0 rounded-lg p-1.5 disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </form>
    </>
  );
}
