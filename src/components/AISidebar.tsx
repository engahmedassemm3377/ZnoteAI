import React, { useEffect, useRef, useState } from 'react';
import {
  ExternalLink,
  KeyRound,
  Sparkles,
  X,
} from 'lucide-react';
import {
  AI_PROVIDERS,
  createId,
  type AIProviderId,
  type ChatActionRecord,
  type ChatMessage,
  type LongTermMemory,
  type MemoryCategory,
  type Note,
  type OrganizeProposal,
  type WebCitation,
} from '../types';
import {
  buildZNoteSystemPrompt,
  extractMemoriesFromMessages,
  formatMemoriesForPrompt,
  generateWeeklyDigest,
  getMemoryCategoryLabel,
  hasMemorySignal,
  organizeNotesWithAI,
  retrieveRelevantNotes,
  runZNoteAgent,
  selectRelevantMemories,
  summarizeChatHistory,
  transformNoteText,
  type ActiveProviderCreds,
  type TransformKind,
} from '../lib/aiProviders';
import { AIProviderSwitcher } from './AIProviderSwitcher';
import { AIActionPanel } from './AIActionPanel';
import { AIChatPanel } from './AIChatPanel';
import { AIMemoryPanel } from './AIMemoryPanel';
import { AIOrganizePanel } from './AIOrganizePanel';

const COMPACT_THRESHOLD = 30;
const KEEP_VERBATIM_COUNT = 10;
const MANUAL_COMPACT_MIN = 12;

interface AISidebarProps {
  open: boolean;
  onClose: () => void;
  notes: Note[];
  activeNote: Note | null;
  allLabels: string[];
  activeLabelFilter?: string;
  creds: ActiveProviderCreds | null;
  vaultExists: boolean;
  isVaultUnlocked: boolean;
  sessionMessages: ChatMessage[];
  sessionSummary: string;
  sessionSummarizedCount: number;
  sessionLastCompactedAt?: string;
  memories: LongTermMemory[];
  onSessionChange: (
    messages: ChatMessage[],
    summary: string,
    summarizedCount: number,
    lastCompactedAt?: string
  ) => void;
  onSaveMemory: (input: {
    category: MemoryCategory;
    content: string;
    source: LongTermMemory['source'];
  }) => Promise<{ record: LongTermMemory; isUpdate: boolean; previousMemory?: LongTermMemory }>;
  onUpdateMemory: (
    memory: LongTermMemory,
    category: MemoryCategory,
    content: string
  ) => Promise<void>;
  onRestoreMemory: (memory: LongTermMemory) => Promise<void>;
  onDeleteMemory: (memoryId: string) => Promise<LongTermMemory | null>;
  onRequestClearAllMemories: () => void;
  onOpenVault: (tab?: 'keys' | 'sync' | 'folder') => void;
  onChangeProviderModel: (provider: AIProviderId, model: string) => Promise<void>;
  onJumpToNote: (noteId: string) => void;
  onPersistNote: (note: Note) => Promise<void>;
  onDeleteCreatedNote: (noteId: string) => Promise<void>;
  onTrashNote: (note: Note) => Promise<void>;
  onApplyProposal: (proposal: OrganizeProposal) => void;
  onCreateDigestNote: (title: string, content: string) => void;
  onApplyActionResult: (mode: 'replace' | 'insert' | 'new', content: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export const AISidebar: React.FC<AISidebarProps> = ({
  open,
  onClose,
  notes,
  activeNote,
  allLabels,
  activeLabelFilter,
  creds,
  vaultExists,
  isVaultUnlocked,
  sessionMessages,
  sessionSummary,
  sessionSummarizedCount,
  sessionLastCompactedAt,
  memories,
  onSessionChange,
  onSaveMemory,
  onUpdateMemory,
  onRestoreMemory,
  onDeleteMemory,
  onRequestClearAllMemories,
  onOpenVault,
  onChangeProviderModel,
  onJumpToNote,
  onPersistNote,
  onDeleteCreatedNote,
  onTrashNote,
  onApplyProposal,
  onCreateDigestNote,
  onApplyActionResult,
  onNotify,
}) => {
  const [tab, setTab] = useState<'chat' | 'organize' | 'actions' | 'memory'>('chat');
  const [scope, setScope] = useState<'all' | 'current' | 'label'>('all');
  const [messages, setMessages] = useState<ChatMessage[]>(sessionMessages);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [isCompacting, setIsCompacting] = useState(false);
  const [chatPhase, setChatPhase] = useState<'idle' | 'searching' | 'thinking'>('idle');
  const [statusLabel, setStatusLabel] = useState('');
  const [proposals, setProposals] = useState<OrganizeProposal[]>([]);
  const [organizing, setOrganizing] = useState(false);
  const [digesting, setDigesting] = useState(false);
  const [actionResult, setActionResult] = useState<{ label: string; text: string } | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<ChatMessage[]>(sessionMessages);
  const summaryRef = useRef<string>(sessionSummary);
  const summarizedCountRef = useRef<number>(sessionSummarizedCount);
  const lastCompactedAtRef = useRef<string | undefined>(sessionLastCompactedAt);
  const memoriesRef = useRef<LongTermMemory[]>(memories);
  const condensingRef = useRef(false);

  // Sync hydrated session memory when App finishes reading IndexedDB
  useEffect(() => {
    if (streaming) return;
    setMessages(sessionMessages);
    messagesRef.current = sessionMessages;
  }, [sessionMessages, streaming]);

  useEffect(() => {
    summaryRef.current = sessionSummary;
  }, [sessionSummary]);

  useEffect(() => {
    summarizedCountRef.current = sessionSummarizedCount;
  }, [sessionSummarizedCount]);

  useEffect(() => {
    lastCompactedAtRef.current = sessionLastCompactedAt;
  }, [sessionLastCompactedAt]);

  useEffect(() => {
    memoriesRef.current = memories;
  }, [memories]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, streaming]);

  const commitMessages = (
    updater: (prev: ChatMessage[]) => ChatMessage[],
    persist = false
  ) => {
    const next = updater(messagesRef.current);
    messagesRef.current = next;
    setMessages(next);
    if (persist) {
      onSessionChange(
        next,
        summaryRef.current,
        summarizedCountRef.current,
        lastCompactedAtRef.current
      );
    }
    return next;
  };

  const compactSession = async (allMsgs: ChatMessage[], force = false) => {
    if (!creds || condensingRef.current) return;
    const uncompacted = allMsgs.length - summarizedCountRef.current;
    if (!force && uncompacted < COMPACT_THRESHOLD) return;
    if (force && uncompacted < MANUAL_COMPACT_MIN) return;

    const targetCutoff = Math.max(
      summarizedCountRef.current,
      allMsgs.length - KEEP_VERBATIM_COUNT
    );
    const sliceToFold = allMsgs.slice(summarizedCountRef.current, targetCutoff);
    if (sliceToFold.length === 0) return;

    condensingRef.current = true;
    setIsCompacting(true);
    try {
      const [nextSummary, extracted] = await Promise.all([
        summarizeChatHistory(creds, summaryRef.current, sliceToFold),
        extractMemoriesFromMessages(creds, sliceToFold, memoriesRef.current).catch(() => []),
      ]);

      for (const candidate of extracted) {
        await onSaveMemory({
          category: candidate.category,
          content: candidate.content,
          source: 'compaction',
        }).catch(() => {});
      }

      if (nextSummary) {
        const compactedAt = new Date().toISOString();
        summaryRef.current = nextSummary;
        summarizedCountRef.current = targetCutoff;
        lastCompactedAtRef.current = compactedAt;
        onSessionChange(messagesRef.current, nextSummary, targetCutoff, compactedAt);
        onNotify(
          `Compacted ${sliceToFold.length} earlier messages (kept last ${KEEP_VERBATIM_COUNT} verbatim).`,
          'info'
        );
      }
    } catch {
      // Non-critical background maintenance; retry on a later turn
    } finally {
      condensingRef.current = false;
      setIsCompacting(false);
    }
  };

  const maybeExtractTurnMemories = async (
    assistantId: string,
    turnMessages: ChatMessage[],
    query: string,
    priorUserTexts: string[],
    alreadySavedViaTool: boolean
  ) => {
    if (!creds || alreadySavedViaTool) return;
    if (!hasMemorySignal(query, priorUserTexts)) return;

    try {
      const candidates = await extractMemoriesFromMessages(
        creds,
        turnMessages,
        memoriesRef.current
      );
      if (candidates.length === 0) return;

      const addedChips: ChatActionRecord[] = [];
      for (const candidate of candidates) {
        const saved = await onSaveMemory({
          category: candidate.category,
          content: candidate.content,
          source: 'auto',
        });
        addedChips.push({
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

      if (addedChips.length > 0) {
        commitMessages(
          (prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, actions: [...(m.actions ?? []), ...addedChips] }
                : m
            ),
          true
        );
      }
    } catch {
      // Quietly ignore transient background extraction errors
    }
  };

  const scopedNotes = (() => {
    const clean = notes.filter((n) => !n.isTrashed);
    if (scope === 'current' && activeNote) return [activeNote];
    if (scope === 'label' && activeLabelFilter) {
      return clean.filter((n) => n.labels.includes(activeLabelFilter));
    }
    return clean;
  })();

  const handleSend = async (promptText?: string) => {
    const query = (promptText ?? input).trim();
    if (!query || streaming) return;
    if (!creds) {
      onOpenVault('keys');
      return;
    }

    const allPriorClean = messagesRef.current.filter((m) => !m.error && m.content.trim());
    const priorUserTexts = allPriorClean
      .filter((m) => m.role === 'user')
      .map((m) => m.content);
    const liveWindowStart = Math.max(
      0,
      Math.min(summarizedCountRef.current, messagesRef.current.length)
    );
    const verbatimHistory = messagesRef.current
      .slice(liveWindowStart)
      .filter((m) => !m.error && m.content.trim())
      .map((m) => ({
        role: m.role as 'user' | 'assistant',
        content: m.content,
      }));

    const userMsg: ChatMessage = {
      id: createId('msg'),
      role: 'user',
      content: query,
      createdAt: new Date().toISOString(),
    };
    const assistantId = createId('msg');
    const placeholder: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
    };

    commitMessages((prev) => [...prev, userMsg, placeholder], false);
    setInput('');
    setStreaming(true);
    setChatPhase(scopedNotes.length > 6 ? 'searching' : 'thinking');
    setStatusLabel(
      scopedNotes.length > 6 ? 'Scanning notebook vector memory...' : 'Thinking...'
    );

    const controller = new AbortController();
    abortRef.current = controller;
    const liveActions: ChatActionRecord[] = [];
    let liveWebSources: WebCitation[] = [];

    try {
      const retrieval = await retrieveRelevantNotes(creds, query, scopedNotes, {
        maxTopNotes: 8,
        maxContextChars: 14000,
        signal: controller.signal,
      });

      setChatPhase('thinking');
      setStatusLabel('Thinking...');

      const relevantMemories = selectRelevantMemories(memoriesRef.current, query, 16);
      const longTermMemoryContext = formatMemoriesForPrompt(relevantMemories);

      const systemPrompt = buildZNoteSystemPrompt({
        notesContext: retrieval.notesContext,
        noteIndex: retrieval.noteIndex,
        totalNotes: scopedNotes.length,
        retrievedCount: retrieval.topNotes.length,
        sessionSummary: summaryRef.current,
        longTermMemoryContext,
        activeNoteTitle: activeNote?.title || undefined,
        activeNoteId: activeNote?.id || undefined,
        availableLabels: allLabels,
        latestUserMessage: query,
      });

      const agentResult = await runZNoteAgent({
        creds,
        systemPrompt,
        history: verbatimHistory,
        userQuery: query,
        notes: scopedNotes,
        memories: memoriesRef.current,
        signal: controller.signal,
        callbacks: {
          persistNote: onPersistNote,
          saveMemory: onSaveMemory,
          deleteMemory: onDeleteMemory,
          onStatus: (label) => setStatusLabel(label),
          onAction: (action) => {
            liveActions.push(action);
            commitMessages(
              (prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, actions: [...liveActions] } : m
                ),
              false
            );
          },
          onWebSources: (sources) => {
            liveWebSources = sources;
            commitMessages(
              (prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, webSources: [...liveWebSources] } : m
                ),
              false
            );
          },
        },
      });

      const fullReply = agentResult.reply;
      const replyLower = fullReply.toLowerCase();
      const citationCandidates = [
        ...agentResult.referencedNotes,
        ...retrieval.topNotes.map((r) => r.note),
        ...scopedNotes.filter((n) => !retrieval.topNotes.some((r) => r.note.id === n.id)),
      ];
      const seenCitationIds = new Set<string>();
      const matchedCitations = citationCandidates
        .filter((n) => {
          if (seenCitationIds.has(n.id)) return false;
          const title = (n.title || '').trim().toLowerCase();
          if (title.length >= 3 && title !== 'untitled note' && replyLower.includes(title)) {
            seenCitationIds.add(n.id);
            return true;
          }
          return false;
        })
        .slice(0, 5)
        .map((n) => ({ noteId: n.id, title: n.title || 'Untitled note' }));

      const finalAssistantMsg: ChatMessage = {
        ...placeholder,
        content: fullReply || 'No response received.',
        citations: matchedCitations,
        actions: agentResult.actions,
        webSources: agentResult.webSources,
      };

      const completed = commitMessages(
        (prev) => prev.map((m) => (m.id === assistantId ? finalAssistantMsg : m)),
        true
      );

      const savedMemoryInTurn = agentResult.actions.some(
        (a) => a.tool === 'remember_fact'
      );
      void maybeExtractTurnMemories(
        assistantId,
        [userMsg, finalAssistantMsg],
        query,
        priorUserTexts,
        savedMemoryInTurn
      ).finally(() => {
        void compactSession(completed, false);
      });
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        commitMessages(
          (prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    content: m.content || 'Stopped.',
                    actions: liveActions,
                    webSources: liveWebSources,
                  }
                : m
            ),
          true
        );
      } else {
        commitMessages(
          (prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    content: (err as Error).message || 'AI request failed.',
                    error: true,
                    actions: liveActions,
                    webSources: liveWebSources,
                  }
                : m
            ),
          true
        );
      }
    } finally {
      setStreaming(false);
      setChatPhase('idle');
      setStatusLabel('');
      abortRef.current = null;
    }
  };

  const updateActionStatus = (
    messageId: string,
    actionId: string,
    status: ChatActionRecord['status']
  ) => {
    commitMessages(
      (prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                actions: (m.actions ?? []).map((a) =>
                  a.id === actionId ? { ...a, status } : a
                ),
              }
            : m
        ),
      true
    );
  };

  const handleUndoAction = async (messageId: string, action: ChatActionRecord) => {
    if (!action.undoSnapshot) return;
    try {
      const snap = action.undoSnapshot;
      if (snap.kind === 'created' && action.noteId) {
        await onDeleteCreatedNote(action.noteId);
        onNotify(`Undid creation of “${action.noteTitle || 'note'}”.`, 'info');
      } else if (snap.kind === 'updated' && action.noteId) {
        await onPersistNote({
          ...snap.previousNote,
          updatedAt: new Date().toISOString(),
          syncStatus: 'local',
        });
        onNotify(`Restored “${action.noteTitle || 'note'}”.`, 'info');
      } else if (snap.kind === 'memory_created' && action.memoryId) {
        await onDeleteMemory(action.memoryId);
        onNotify('Removed saved memory.', 'info');
      } else if (snap.kind === 'memory_updated' || snap.kind === 'memory_deleted') {
        await onRestoreMemory(snap.previousMemory);
        onNotify('Restored previous memory.', 'info');
      }
      updateActionStatus(messageId, action.id, 'undone');
    } catch (err) {
      onNotify((err as Error).message || 'Could not undo action.', 'error');
    }
  };

  const handleConfirmTrash = async (messageId: string, action: ChatActionRecord) => {
    const target = notes.find((n) => n.id === action.noteId);
    if (!target) {
      updateActionStatus(messageId, action.id, 'cancelled');
      onNotify('Note was already removed.', 'info');
      return;
    }
    await onTrashNote(target);
    updateActionStatus(messageId, action.id, 'completed');
  };

  const handleCancelTrash = (messageId: string, action: ChatActionRecord) => {
    updateActionStatus(messageId, action.id, 'cancelled');
  };

  const handleClearSession = () => {
    abortRef.current?.abort();
    messagesRef.current = [];
    summaryRef.current = '';
    summarizedCountRef.current = 0;
    lastCompactedAtRef.current = undefined;
    setMessages([]);
    setChatPhase('idle');
    onSessionChange([], '', 0, undefined);
    onNotify('Started a fresh chat. Your long-term memory is kept.', 'info');
  };

  const handleOrganize = async () => {
    if (!creds) {
      onOpenVault('keys');
      return;
    }
    setOrganizing(true);
    try {
      const list = await organizeNotesWithAI(creds, notes, allLabels);
      setProposals(list);
      if (list.length === 0) {
        onNotify('Your notes already look well organized.', 'info');
      }
    } catch (err) {
      onNotify((err as Error).message || 'Could not organize notes.', 'error');
    } finally {
      setOrganizing(false);
    }
  };

  const handleDigest = async () => {
    if (!creds) {
      onOpenVault('keys');
      return;
    }
    setDigesting(true);
    try {
      const digest = await generateWeeklyDigest(creds, notes);
      onCreateDigestNote(digest.title, digest.content);
      onNotify('Created digest note in your board.', 'success');
    } catch (err) {
      onNotify((err as Error).message || 'Could not generate digest.', 'error');
    } finally {
      setDigesting(false);
    }
  };

  const runAction = async (kind: TransformKind, label: string) => {
    if (!creds) {
      onOpenVault('keys');
      return;
    }
    if (!activeNote) {
      onNotify('Open or select a note first.', 'info');
      return;
    }
    const text = activeNote.isChecklist
      ? activeNote.checklistItems.map((i) => `- [${i.checked ? 'x' : ' '}] ${i.text}`).join('\n')
      : activeNote.content;
    if (!text.trim() && !activeNote.title.trim()) {
      onNotify('Selected note is empty.', 'info');
      return;
    }
    setActionLoading(kind);
    try {
      const out = await transformNoteText(creds, activeNote.title, text, kind);
      setActionResult({ label, text: out });
    } catch (err) {
      onNotify((err as Error).message || 'AI action failed.', 'error');
    } finally {
      setActionLoading(null);
    }
  };

  const handleApplyAllProposals = () => {
    proposals
      .filter((proposal) => !proposal.applied && !proposal.dismissed)
      .forEach((proposal) => onApplyProposal(proposal));
    setProposals((previousProposals) =>
      previousProposals.map((proposal) => ({ ...proposal, applied: true }))
    );
    onNotify('Applied all organization suggestions.', 'success');
  };

  const handleApplyProposal = (proposal: OrganizeProposal) => {
    onApplyProposal(proposal);
    setProposals((previousProposals) =>
      previousProposals.map((candidate) =>
        candidate.id === proposal.id ? { ...candidate, applied: true } : candidate
      )
    );
  };

  const handleDismissProposal = (proposalId: string) => {
    setProposals((previousProposals) =>
      previousProposals.map((proposal) =>
        proposal.id === proposalId ? { ...proposal, dismissed: true } : proposal
      )
    );
  };

  const handleApplyActionResult = (
    mode: 'replace' | 'insert' | 'new',
    content: string
  ) => {
    onApplyActionResult(mode, content);
    setActionResult(null);
  };

  if (!open) return null;

  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 z-40 bg-slate-950/35 backdrop-blur-[1px] lg:hidden"
      />
      <aside
        className="cove-glass fixed inset-y-0 right-0 z-50 flex h-full w-full max-w-[360px] flex-col border-l shadow-2xl lg:sticky lg:top-16 lg:z-20 lg:h-[calc(100vh-4rem)] lg:w-[360px] lg:shrink-0 lg:shadow-none"
        aria-label="AI Assistant Sidebar"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-slate-900/[0.07] px-4 py-3 dark:border-cyan-300/15">
          <div className="min-w-0 flex-1 pr-3">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-teal-600 dark:text-cyan-300" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-sky-50">Z-Note</h2>
          </div>
          {creds ? (
            <AIProviderSwitcher
              creds={creds}
              onChange={onChangeProviderModel}
              onConfigure={() => onOpenVault('keys')}
            />
          ) : (
            <button
              type="button"
              onClick={() => onOpenVault('keys')}
              className="mt-1 text-[11px] font-medium text-teal-700 hover:underline dark:text-cyan-300"
            >
              Configure AI provider
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Collapse AI sidebar"
          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-900/5 hover:text-slate-900 dark:text-sky-200/75 dark:hover:bg-white/10 dark:hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="shrink-0 border-b border-slate-900/[0.06] px-3 py-2 dark:border-cyan-300/12">
        <div className="grid grid-cols-4 gap-1 rounded-lg bg-slate-900/[0.05] p-1 dark:bg-white/[0.06]">
          {(
            [
              { id: 'chat', label: 'Chat' },
              { id: 'organize', label: 'Organize' },
              { id: 'actions', label: 'Actions' },
              {
                id: 'memory',
                label: memories.length > 0 ? `Memory` : 'Memory',
                count: memories.length,
              },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center justify-center gap-1 rounded-md py-1.5 text-[11.5px] font-medium cove-transition whitespace-nowrap ${
                tab === t.id
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-cyan-400/20 dark:text-teal-200'
                  : 'text-slate-600 hover:text-slate-900 dark:text-sky-200/70 dark:hover:text-white'
              }`}
            >
              <span>{t.label}</span>
              {'count' in t && t.count > 0 && (
                <span className="text-[10px] opacity-65">{t.count}</span>
              )}
            </button>
          ))}
        </div>
      </div>

      {tab === 'memory' ? (
        <AIMemoryPanel
          memories={memories}
          sessionSummary={sessionSummary}
          summarizedCount={sessionSummarizedCount}
          lastCompactedAt={sessionLastCompactedAt}
          onAddMemory={async (category, content) => {
            const saved = await onSaveMemory({ category, content, source: 'explicit' });
            onNotify(saved.isUpdate ? 'Updated existing memory.' : 'Saved to memory.', 'success');
          }}
          onUpdateMemory={async (memory, category, content) => {
            await onUpdateMemory(memory, category, content);
            onNotify('Updated memory.', 'success');
          }}
          onDeleteMemory={async (memoryId) => {
            await onDeleteMemory(memoryId);
            onNotify('Deleted memory.', 'info');
          }}
          onRequestClearAll={onRequestClearAllMemories}
        />
      ) : !creds ? (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-teal-600/20 bg-teal-600/10 text-teal-700 dark:border-cyan-300/25 dark:bg-cyan-400/12 dark:text-cyan-300">
            <KeyRound className="h-5 w-5" />
          </div>
          <h3 className="mt-4 text-base font-semibold text-slate-900 dark:text-sky-50">
            {vaultExists && !isVaultUnlocked ? 'Unlock your key vault' : 'Bring your own AI key'}
          </h3>
          <p className="mt-2 max-w-[270px] text-sm leading-relaxed text-slate-600 dark:text-sky-200/75">
            {vaultExists && !isVaultUnlocked
              ? 'Your encrypted API keys are saved on this device. Unlock your vault to use AI features.'
              : 'Z-Notes supports 3 providers. Add any 1 API key—requests go straight from your browser.'}
          </p>

          <div className="mt-4 w-full max-w-[270px] space-y-1.5 text-left">
            {(['openrouter', 'google', 'groq'] as AIProviderId[]).map((pid) => {
              const meta = AI_PROVIDERS[pid];
              return (
                <a
                  key={pid}
                  href={meta.docsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between rounded-xl border border-sky-200/80 bg-white/65 px-3 py-2 text-xs font-medium text-slate-800 hover:bg-white dark:border-cyan-300/18 dark:bg-white/[0.04] dark:text-sky-100 dark:hover:bg-cyan-400/12 cove-transition"
                >
                  <span>{meta.name}</span>
                  <span className="inline-flex items-center gap-1 text-sky-700 dark:text-cyan-300">
                    Get key
                    <ExternalLink className="h-3 w-3" />
                  </span>
                </a>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => onOpenVault('keys')}
            className="cove-accent-btn mt-4 w-full max-w-[270px] rounded-lg px-4 py-2 text-sm font-medium whitespace-nowrap"
          >
            {vaultExists && !isVaultUnlocked ? 'Unlock Vault' : 'Add AI Key'}
          </button>
          <p className="mt-3 text-xs text-slate-500 dark:text-sky-300/55">
            All note editing, Markdown sync, and exports work free without a key.
          </p>
        </div>
      ) : tab === 'chat' ? (
        <AIChatPanel
          notes={notes}
          activeNote={activeNote}
          activeLabelFilter={activeLabelFilter}
          messages={messages}
          summarizedCount={sessionSummarizedCount}
          sessionSummary={sessionSummary}
          isCompacting={isCompacting}
          chatPhase={chatPhase}
          statusLabel={statusLabel}
          streaming={streaming}
          scope={scope}
          input={input}
          endRef={endRef}
          onScopeChange={setScope}
          onCompactNow={() => void compactSession(messagesRef.current, true)}
          onOpenMemoryTab={() => setTab('memory')}
          onClearSession={handleClearSession}
          onJumpToNote={onJumpToNote}
          onUndoAction={handleUndoAction}
          onConfirmTrash={handleConfirmTrash}
          onCancelTrash={handleCancelTrash}
          onSend={handleSend}
          onStop={() => abortRef.current?.abort()}
          onInputChange={setInput}
        />
      ) : tab === 'organize' ? (
        <AIOrganizePanel
          proposals={proposals}
          isOrganizing={organizing}
          isDigesting={digesting}
          onOrganize={handleOrganize}
          onDigest={handleDigest}
          onApplyAll={handleApplyAllProposals}
          onApply={handleApplyProposal}
          onDismiss={handleDismissProposal}
          onJumpToNote={onJumpToNote}
        />
      ) : (
        <AIActionPanel
          activeNote={activeNote}
          actionLoading={actionLoading}
          actionResult={actionResult}
          onRunAction={runAction}
          onApplyActionResult={handleApplyActionResult}
          onNotify={onNotify}
        />
      )}
      </aside>
    </>
  );
};
