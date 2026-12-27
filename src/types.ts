export type NoteColor =
  | 'default'
  | 'mist'
  | 'seafoam'
  | 'sand'
  | 'blush'
  | 'lavender'
  | 'sky'
  | 'butter';

export type NoteTextColor =
  | 'default'
  | 'teal'
  | 'cyan'
  | 'blue'
  | 'violet'
  | 'rose'
  | 'amber'
  | 'emerald'
  | 'slate';

export type HighlightColor =
  | 'yellow'
  | 'teal'
  | 'sky'
  | 'lavender'
  | 'rose'
  | 'green';

export type TextSize = 'sm' | 'md' | 'lg' | 'xl';

export type AIProviderId = 'openrouter' | 'google' | 'groq';

export type SyncStatus = 'local' | 'syncing' | 'synced' | 'conflict';

export type AppView = 'notes' | 'reminders' | 'archive' | 'trash' | `label:${string}`;

export interface ChecklistItem {
  id: string;
  text: string;
  checked: boolean;
}

export interface AttachmentMeta {
  id: string;
  noteId: string;
  name: string;
  mimeType: string;
  size: number;
  isImage: boolean;
  createdAt: string;
  driveFileId?: string;
}

export interface Note {
  id: string;
  title: string;
  content: string;
  isChecklist: boolean;
  checklistItems: ChecklistItem[];
  color: NoteColor;
  textColor?: NoteTextColor;
  labels: string[];
  isPinned: boolean;
  isArchived: boolean;
  isTrashed: boolean;
  trashedAt?: string;
  textSize: TextSize;
  reminderAt?: string;
  attachments: AttachmentMeta[];
  createdAt: string;
  updatedAt: string;
  driveFileId?: string;
  contentHash?: string;
  syncStatus: SyncStatus;
  fileName?: string;
}

export interface EncryptedPayload {
  version: 1;
  iv: string; // base64 96-bit
  data: string; // base64 ciphertext
}

export interface StoredVaultRecord {
  id: 'primary';
  salt: string; // base64 128-bit
  verifier: EncryptedPayload;
  encryptedKeys?: EncryptedPayload;
  syncKeysToDrive: boolean;
  activeProvider: AIProviderId;
  providerModels: Record<AIProviderId, string>;
  updatedAt: string;
}

export interface DecryptedApiKeys {
  openrouter?: string;
  google?: string;
  groq?: string;
}

export interface DriveConflict {
  noteId: string;
  localNote: Note;
  remoteNote: Note;
}

export interface ChatCitation {
  noteId: string;
  title: string;
}

export interface WebCitation {
  title: string;
  url: string;
  snippet?: string;
}

export interface WebImageCandidate {
  id: string;
  title: string;
  imageUrl: string;
  thumbnailUrl: string;
  sourceUrl: string;
  credit: string;
  width?: number;
  height?: number;
}

export type ChatActionStatus =
  | 'completed'
  | 'pending_confirm'
  | 'undone'
  | 'cancelled'
  | 'error';

export type MemoryCategory =
  | 'identity'
  | 'preference'
  | 'favorite'
  | 'recurring'
  | 'fact'
  | 'goal';

export type MemorySource = 'explicit' | 'auto' | 'compaction';

export interface LongTermMemory {
  id: string;
  category: MemoryCategory;
  content: string;
  source: MemorySource;
  vector: number[];
  hitCount: number;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string;
}

export const MEMORY_CATEGORIES: Array<{ id: MemoryCategory; label: string }> = [
  { id: 'identity', label: 'Identity' },
  { id: 'preference', label: 'Preference' },
  { id: 'favorite', label: 'Favorite' },
  { id: 'recurring', label: 'Recurring' },
  { id: 'goal', label: 'Goal' },
  { id: 'fact', label: 'Fact' },
];

export type ChatActionUndoSnapshot =
  | { kind: 'created' }
  | { kind: 'updated'; previousNote: Note }
  | { kind: 'memory_created' }
  | { kind: 'memory_updated'; previousMemory: LongTermMemory }
  | { kind: 'memory_deleted'; previousMemory: LongTermMemory };

export interface ChatActionRecord {
  id: string;
  tool:
    | 'create_note'
    | 'update_note'
    | 'manage_note_meta'
    | 'request_trash_note'
    | 'remember_fact'
    | 'forget_memory'
    | 'web_search'
    | 'search_web_images'
    | 'search_notes'
    | 'read_note';
  status: ChatActionStatus;
  noteId?: string;
  noteTitle?: string;
  memoryId?: string;
  memoryCategory?: MemoryCategory;
  summary: string;
  detail?: string;
  undoSnapshot?: ChatActionUndoSnapshot;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: ChatCitation[];
  webSources?: WebCitation[];
  actions?: ChatActionRecord[];
  createdAt: string;
  error?: boolean;
}

export interface NoteEmbeddingRecord {
  noteId: string;
  contentHash: string;
  model: string;
  dims: number;
  vector: number[];
  updatedAt: string;
}

export interface ChatSessionRecord {
  messages: ChatMessage[];
  summary: string;
  summarizedCount?: number;
  lastCompactedAt?: string;
  updatedAt: string;
}

export interface OrganizeProposal {
  id: string;
  noteId: string;
  currentTitle: string;
  suggestedTitle?: string;
  suggestedLabels?: string[];
  suggestedColor?: NoteColor;
  reason: string;
  applied?: boolean;
  dismissed?: boolean;
}

export interface ToastItem {
  id: string;
  message: string;
  tone?: 'info' | 'success' | 'error';
  actionLabel?: string;
  onAction?: () => void;
}

export const NOTE_COLORS: Array<{
  id: NoteColor;
  label: string;
  lightSwatch: string;
  darkSwatch: string;
  className: string;
}> = [
  { id: 'default', label: 'Default', lightSwatch: '#FFFFFF', darkSwatch: '#13284A', className: 'note-tint-default' },
  { id: 'mist', label: 'Mist', lightSwatch: '#DDE8F1', darkSwatch: '#123A5C', className: 'note-tint-mist' },
  { id: 'seafoam', label: 'Seafoam', lightSwatch: '#D5EDE7', darkSwatch: '#0E4855', className: 'note-tint-seafoam' },
  { id: 'sand', label: 'Sand', lightSwatch: '#EFE4D0', darkSwatch: '#473D32', className: 'note-tint-sand' },
  { id: 'blush', label: 'Blush', lightSwatch: '#F2DCDE', darkSwatch: '#4C2840', className: 'note-tint-blush' },
  { id: 'lavender', label: 'Lavender', lightSwatch: '#E4DEF4', darkSwatch: '#33285C', className: 'note-tint-lavender' },
  { id: 'sky', label: 'Sky', lightSwatch: '#D6E6F7', darkSwatch: '#163D76', className: 'note-tint-sky' },
  { id: 'butter', label: 'Butter', lightSwatch: '#F2EBC8', darkSwatch: '#3F4432', className: 'note-tint-butter' },
];

export const TEXT_SIZE_OPTIONS: Array<{ id: TextSize; label: string; editorClass: string; previewClass: string }> = [
  { id: 'sm', label: 'S', editorClass: 'text-[13.5px] leading-[1.6]', previewClass: 'text-[12.5px] leading-[1.5]' },
  { id: 'md', label: 'M', editorClass: 'text-[15px] leading-[1.65]', previewClass: 'text-[13.5px] leading-[1.55]' },
  { id: 'lg', label: 'L', editorClass: 'text-[17px] leading-[1.65]', previewClass: 'text-[15px] leading-[1.6]' },
  { id: 'xl', label: 'XL', editorClass: 'text-[20px] leading-[1.6]', previewClass: 'text-[16.5px] leading-[1.55]' },
];

export interface ProviderModelPreset {
  id: string;
  label: string;
  quota: string;
  recommended?: boolean;
}

export interface ProviderMeta {
  id: AIProviderId;
  name: string;
  placeholder: string;
  docsUrl: string;
  defaultModel: string;
  freeQuota: string;
  presetModels: ProviderModelPreset[];
  description: string;
}

export const AI_PROVIDERS: Record<AIProviderId, ProviderMeta> = {
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    placeholder: 'sk-or-v1-...',
    docsUrl: 'https://openrouter.ai/keys',
    defaultModel: 'openrouter/free',
    freeQuota: 'Free tier: 20 req/min · 50 req/day (auto-router avoids hitting limits)',
    presetModels: [
      {
        id: 'openrouter/free',
        label: 'Auto Free Router (Recommended)',
        quota: 'Best availability · auto-switches free models',
        recommended: true,
      },
      {
        id: 'nvidia/nemotron-3.5-lightning:free',
        label: 'Nemotron 3.5 Lightning (Free)',
        quota: 'Fast text · 20 RPM / 50 RPD',
      },
      {
        id: 'nvidia/nemotron-3.5-super-vl:free',
        label: 'Nemotron 3.5 Super VL (Free)',
        quota: 'All-rounder · 20 RPM / 50 RPD',
      },
      {
        id: 'nvidia/nemotron-3-ultra-550b-a55b:free',
        label: 'Nemotron 3 Ultra (Free)',
        quota: 'Deeper reasoning · 20 RPM / 50 RPD',
      },
    ],
    description: '100% free-tier models with automatic failover via openrouter/free.',
  },
  google: {
    id: 'google',
    name: 'Google Gemini',
    placeholder: 'AIza...',
    docsUrl: 'https://aistudio.google.com/apikey',
    defaultModel: 'gemini-3.5-flash-lite',
    freeQuota: 'Free tier · highest speed & daily quota on Flash-Lite',
    presetModels: [
      {
        id: 'gemini-3.5-flash-lite',
        label: 'Gemini 3.5 Flash-Lite (Recommended)',
        quota: 'Fastest · highest free quota',
        recommended: true,
      },
      {
        id: 'gemini-helium',
        label: 'Gemini Helium (Free)',
        quota: 'Deeper reasoning · slower free tier',
      },
    ],
    description: 'Use your own Gemini key, encrypted in your local vault.',
  },
  groq: {
    id: 'groq',
    name: 'Groq',
    placeholder: 'gsk_...',
    docsUrl: 'https://console.groq.com/keys',
    defaultModel: 'openai/gpt-oss-20b',
    freeQuota: 'Free tier: 10 req/min · 100 req/day · 200K tokens/day per model',
    presetModels: [
      {
        id: 'openai/gpt-oss-20b',
        label: 'GPT-OSS 20B (Recommended)',
        quota: 'Fastest · 100 req/day free',
        recommended: true,
      },
      {
        id: 'qwen/qwen3.8-27b',
        label: 'Qwen 3.8 27B (Free)',
        quota: 'Balanced · 100 req/day free',
      },
      {
        id: 'openai/gpt-oss-120b',
        label: 'GPT-OSS 120B (Free)',
        quota: 'Smarter · 100 req/day free',
      },
    ],
    description: 'Ultra-fast free-tier inference (100 req/day per model).',
  },
};

export function sanitizeFreeModelId(provider: AIProviderId, modelId?: string): string {
  const allowed = AI_PROVIDERS[provider].presetModels;
  if (modelId && allowed.some((m) => m.id === modelId)) {
    return modelId;
  }
  return AI_PROVIDERS[provider].defaultModel;
}

export function createId(prefix = 'n'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function getTextSizeMeta(size: TextSize) {
  return TEXT_SIZE_OPTIONS.find((t) => t.id === size) ?? TEXT_SIZE_OPTIONS[1];
}

export const NOTE_TEXT_COLORS: Array<{
  id: NoteTextColor;
  label: string;
  lightSwatch: string;
  darkSwatch: string;
  className: string;
}> = [
  { id: 'default', label: 'Default', lightSwatch: '#1E293B', darkSwatch: '#F0F9FF', className: '' },
  { id: 'teal', label: 'Teal', lightSwatch: '#0F766E', darkSwatch: '#5EEAD4', className: 'text-teal-700 dark:text-teal-300' },
  { id: 'cyan', label: 'Cyan', lightSwatch: '#0369A1', darkSwatch: '#67E8F9', className: 'text-sky-700 dark:text-cyan-300' },
  { id: 'blue', label: 'Blue', lightSwatch: '#1D4ED8', darkSwatch: '#93C5FD', className: 'text-blue-700 dark:text-blue-300' },
  { id: 'violet', label: 'Violet', lightSwatch: '#6D28D9', darkSwatch: '#C4B5FD', className: 'text-violet-700 dark:text-violet-300' },
  { id: 'rose', label: 'Rose', lightSwatch: '#BE123C', darkSwatch: '#FDA4AF', className: 'text-rose-700 dark:text-rose-300' },
  { id: 'amber', label: 'Amber', lightSwatch: '#B45309', darkSwatch: '#FCD34D', className: 'text-amber-700 dark:text-amber-300' },
  { id: 'emerald', label: 'Emerald', lightSwatch: '#047857', darkSwatch: '#6EE7B7', className: 'text-emerald-700 dark:text-emerald-300' },
  { id: 'slate', label: 'Muted', lightSwatch: '#64748B', darkSwatch: '#94A3B8', className: 'text-slate-500 dark:text-slate-400' },
];

export const HIGHLIGHT_COLORS: Array<{
  id: HighlightColor;
  label: string;
  lightSwatch: string;
  darkSwatch: string;
  className: string;
}> = [
  { id: 'yellow', label: 'Yellow', lightSwatch: '#FDE68A', darkSwatch: '#F59E0B', className: 'rounded-sm bg-amber-200/80 px-1 py-0.5 text-slate-900 dark:bg-amber-400/25 dark:text-amber-100' },
  { id: 'teal', label: 'Teal', lightSwatch: '#99F6E4', darkSwatch: '#14B8A6', className: 'rounded-sm bg-teal-200/75 px-1 py-0.5 text-slate-900 dark:bg-teal-400/25 dark:text-teal-100' },
  { id: 'sky', label: 'Sky', lightSwatch: '#BAE6FD', darkSwatch: '#0EA5E9', className: 'rounded-sm bg-sky-200/80 px-1 py-0.5 text-slate-900 dark:bg-sky-400/25 dark:text-sky-100' },
  { id: 'lavender', label: 'Lavender', lightSwatch: '#DDD6FE', darkSwatch: '#8B5CF6', className: 'rounded-sm bg-violet-200/80 px-1 py-0.5 text-slate-900 dark:bg-violet-400/25 dark:text-violet-100' },
  { id: 'rose', label: 'Rose', lightSwatch: '#FECDD3', darkSwatch: '#F43F5E', className: 'rounded-sm bg-rose-200/80 px-1 py-0.5 text-slate-900 dark:bg-rose-400/25 dark:text-rose-100' },
  { id: 'green', label: 'Green', lightSwatch: '#A7F3D0', darkSwatch: '#10B981', className: 'rounded-sm bg-emerald-200/80 px-1 py-0.5 text-slate-900 dark:bg-emerald-400/25 dark:text-emerald-100' },
];

export function normalizeTextColorId(raw: string): NoteTextColor | null {
  const c = raw.trim().toLowerCase();
  if (c === 'default' || c === 'none' || c === 'reset') return 'default';
  if (c === 'red' || c === 'pink' || c === 'rose') return 'rose';
  if (c === 'purple' || c === 'lavender' || c === 'violet') return 'violet';
  if (c === 'green' || c === 'emerald') return 'emerald';
  if (c === 'yellow' || c === 'orange' || c === 'gold' || c === 'amber') return 'amber';
  if (c === 'gray' || c === 'grey' || c === 'muted' || c === 'slate') return 'slate';
  if (c === 'sky' || c === 'aqua' || c === 'cyan') return 'cyan';
  if (c === 'teal' || c === 'blue') return c;
  return null;
}

export function normalizeHighlightColorId(raw: string): HighlightColor | null {
  const c = raw.trim().toLowerCase();
  if (c === 'amber' || c === 'gold' || c === 'yellow') return 'yellow';
  if (c === 'cyan' || c === 'blue' || c === 'sky') return 'sky';
  if (c === 'purple' || c === 'violet' || c === 'lavender') return 'lavender';
  if (c === 'red' || c === 'pink' || c === 'rose') return 'rose';
  if (c === 'emerald' || c === 'green') return 'green';
  if (c === 'teal') return 'teal';
  return null;
}

export function getNoteColorClass(color: NoteColor): string {
  return NOTE_COLORS.find((c) => c.id === color)?.className ?? 'note-tint-default';
}

export function getTextColorClass(color?: NoteTextColor): string {
  if (!color || color === 'default') return '';
  return NOTE_TEXT_COLORS.find((c) => c.id === color)?.className ?? '';
}

export function getHighlightColorClass(color: HighlightColor): string {
  return HIGHLIGHT_COLORS.find((c) => c.id === color)?.className ?? HIGHLIGHT_COLORS[0].className;
}

export function formatRelativeDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diffMs = Date.now() - d.getTime();
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min}m ago`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isSafeUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#') || trimmed.startsWith('/')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}
