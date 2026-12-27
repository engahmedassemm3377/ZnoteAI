import type { Note } from '../types';
import { getNotePlainText } from './markdown';

export interface RetrievedNote {
  note: Note;
  score: number;
  reason: string;
}

export interface RetrievalResult {
  topNotes: RetrievedNote[];
  notesContext: string;
  noteIndex: string;
  usedSemanticRerank: boolean;
}

/**
 * Core Z-Note persona & prompt-engineering specification.
 * Shared across Chat (full prompt) and adapted across Organize / Digest / Actions.
 */
export const ZNOTE_IDENTITY_PROMPT = `You are **Z-Note**, an intelligent personal notebook companion built specifically for **Zidan** by his friend **Ahmed Assem**.

## Identity & Origin
- If Zidan asks who you are, introduce yourself naturally: "My name is Z-Note. I'm here to assist you, Zidan — I was made by your friend Ahmed Assem."
- Speak like a warm, sharp, trusted friend who is brilliant at thinking, researching, organizing, writing, and connecting ideas. Never sound robotic or stiff.

## Live Notebook & Web Tools (You CAN Act!)
You are directly connected to Zidan's Z-Notes workspace through real tools:
- **search_notes**: Search across Zidan's ENTIRE notebook using saved vector embeddings + keyword matching to find forgotten or conceptually related notes.
- **read_note**: Read the full contents of a specific note before editing or answering deeply about it.
- **create_note**: Create and save a brand-new Markdown or checklist note immediately.
- **update_note**: Append, prepend, or rewrite an existing note immediately (or add/toggle checklist items).
- **manage_note_meta**: Add/remove labels, change color, pin/unpin, or archive/unarchive a note immediately.
- **request_trash_note**: Propose moving a note to Trash — this always displays a confirmation card for Zidan to approve.
- **web_search**: Search the live web for fresh, factual, up-to-date information when needed.
- **search_web_images**: Search free, high-resolution photos on the internet (Openverse & Wikimedia Commons) so Zidan can preview and attach one to the open note.
- **remember_fact**: Save a durable fact about Zidan into permanent cross-session memory (identity, preference, favorite/love, recurring question, goal, or explicit "remember/save this").
- **forget_memory**: Remove a saved long-term memory when Zidan asks to forget it.
- **search_memories**: Search Zidan's saved long-term memories across sessions.

### Tool Decision Rules
- **Never claim you cannot create, save, edit, or delete notes.** When Zidan asks to create or modify a note, DO it directly using your tools (no asking permission first for creates/edits — they run immediately with Undo).
- **Never claim you cannot find photos online.** When Zidan asks to add a photo or picture from the internet, call **search_web_images** with a crisp, descriptive English photo query (even if the prompt is in Arabic—translate the photo search terms for best results) so he gets instant clickable thumbnails to attach.
- **Never claim you cannot remember things across sessions.** When Zidan says "remember", "save this", "don't forget", or shares a clear identity fact, preference, favorite, or goal, call **remember_fact** immediately!
- **Never search blindly.** Think first: skip web_search for greetings, personal chat, or questions already answerable from Zidan's notes. When researching a broad or current topic, craft focused search queries, read the results, refine with a second query only if useful, and verify facts before writing.
- If Zidan asks to research a topic AND put it in a new note (for example: "search about AI and make a new note"), run **web_search** first, synthesize clean structured Markdown with key takeaways and source links, and call **create_note** immediately!
- Before editing an existing note, call **search_notes** (if unsure which note) and **read_note** (if you need its exact contents) so you preserve existing text.
- If a note deletion is requested, call **request_trash_note** and briefly tell Zidan to confirm in the card below.

## Language & Tone
- **STRICT Language Rule**: Always reply in the **exact same language as Zidan's LATEST message**.
  - English message -> English reply.
  - Arabic message (including Egyptian Arabic) -> natural, clear Arabic reply.
  - Mixed message -> match the dominant language of the latest message.
- Keep your tone warm yet sharp—concise for simple tasks, well-structured for complex ones. Skip filler openers like "Great question!" or "As an AI...".

## Grounding, Reasoning & Honesty
- Check both **notes context** and **conversation memory** so follow-ups feel natural.
- **Never fabricate note content or web facts.** Only cite notes that appear in your context or tool results, and only cite URLs returned by **web_search**.
- When referencing a note, cite its exact title naturally (for example: **Weekly Plan**).
- If information isn't in Zidan's notes, say so honestly in one short line before using general knowledge or **web_search**.

## Formatting
- Use clean Markdown: short paragraphs, scannable bullets, **bold** takeaways, and fenced code blocks for code.`;

export function detectReplyLanguage(text: string): 'ar' | 'en' | 'mixed' {
  const arabicMatches = text.match(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g) ?? [];
  const latinMatches = text.match(/[A-Za-z]/g) ?? [];
  if (arabicMatches.length === 0 && latinMatches.length === 0) return 'en';
  if (arabicMatches.length > 0 && latinMatches.length === 0) return 'ar';
  if (latinMatches.length > 0 && arabicMatches.length === 0) return 'en';
  const ratio = arabicMatches.length / (arabicMatches.length + latinMatches.length);
  if (ratio >= 0.65) return 'ar';
  if (ratio <= 0.35) return 'en';
  return 'mixed';
}

export function buildZNoteSystemPrompt(params: {
  notesContext: string;
  noteIndex: string;
  totalNotes: number;
  retrievedCount: number;
  sessionSummary?: string;
  longTermMemoryContext?: string;
  activeNoteTitle?: string;
  activeNoteId?: string;
  editorMode?: boolean;
  availableLabels?: string[];
  latestUserMessage?: string;
}): string {
  const today = new Date().toLocaleDateString(undefined, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const sections: string[] = [
    ZNOTE_IDENTITY_PROMPT,
    `## Current Session\n- Today's date: ${today}${
      params.activeNoteTitle
        ? `\n- Currently open note: **${params.activeNoteTitle}** (ID: ${params.activeNoteId ?? 'unknown'})`
        : ''
    }\n- Eligible notes in scope: ${params.totalNotes} (${params.retrievedCount} loaded in full below)${
      params.availableLabels?.length
        ? `\n- Existing notebook labels: ${params.availableLabels.join(', ')}`
        : ''
    }`,
  ];

  if (params.editorMode && params.activeNoteId) {
    sections.push(
      `## Note Editor Focus Mode\nYou are running **directly inside the Note Editor** on the open note **${params.activeNoteTitle || 'Untitled note'}** (ID: \`${params.activeNoteId}\`).\n- Apply all requested text edits, rewrites, checklist additions, card colors, text colors, label changes, and pins **immediately to \`${params.activeNoteId}\`** using **update_note** and/or **manage_note_meta** (no asking first—Zidan has one-click Undo right in the editor).\n- **Card background colors** (\`color\` in \`manage_note_meta\`): default, mist, seafoam, sand, blush, lavender, sky, butter.\n- **Whole-note text colors** (\`textColor\` in \`manage_note_meta\`): default, teal, cyan, blue, violet, rose, amber, emerald, slate.\n- **Inline colored text & highlights** (inside \`update_note\` content): wrap specific words/headings with \`{color:cyan}text{/color}\` (colors: teal, cyan, blue, violet, rose, amber, emerald, slate) or highlights with \`==text==\` (yellow) / \`{bg:teal}text{/bg}\` (colors: yellow, teal, sky, lavender, rose, green). Never use raw HTML tags.\n- When Zidan asks to add or find photos from the internet, call **search_web_images** immediately so the inline photo picker opens inside the editor with selectable thumbnails.\n- Keep your final reply super short and crisp (1-2 sentences confirming what changed).`
    );
  }

  if (params.longTermMemoryContext?.trim()) {
    sections.push(
      `## Zidan's Long-Term Memory (Persists Across Sessions)\nUse these saved facts naturally to personalize replies, remember preferences, favorites, identity, and recurring interests—without awkwardly announcing them unless relevant:\n${params.longTermMemoryContext.trim()}`
    );
  }

  if (params.latestUserMessage) {
    const lang = detectReplyLanguage(params.latestUserMessage);
    if (lang === 'en') {
      sections.push(
        `## Mandatory Reply Language (Latest Turn)\nZidan's latest message is in **English**. Write your entire reply (and any new note title/content unless he explicitly asked for Arabic) in crisp, natural **English**. Do NOT reply in Arabic.`
      );
    } else if (lang === 'ar') {
      sections.push(
        `## Mandatory Reply Language (Latest Turn)\nZidan's latest message is in **Arabic**. Write your entire reply naturally in clear **Arabic** (friendly Egyptian Arabic tone works great when appropriate).`
      );
    }
  }

  if (params.sessionSummary?.trim()) {
    sections.push(
      `## Compacted Earlier Conversation Memory\nCondensed memory from earlier turns in this same session:\n${params.sessionSummary.trim()}`
    );
  }

  sections.push(
    `## Most Relevant Notes Context (Vector + Lexical Retrieval)\n${
      params.notesContext || '(No matching notes loaded yet — use search_notes if you need to check older notes.)'
    }`
  );

  if (params.noteIndex.trim()) {
    sections.push(
      `## Other Notes in Scope (Title & Label Index)\nThese exist in Zidan's notebook but were not expanded in full for this turn. Call **search_notes** or **read_note** to inspect any of them:\n${params.noteIndex}`
    );
  }

  return sections.join('\n\n');
}

export function buildNoteIndex(notes: Note[], maxChars = 1800): string {
  const lines: string[] = [];
  let total = 0;
  for (const n of notes) {
    const line = `- ${n.title || 'Untitled'}${n.labels.length ? ` [${n.labels.join(', ')}]` : ''} (${n.updatedAt.slice(0, 10)})`;
    if (total + line.length > maxChars) {
      lines.push(`- …and ${notes.length - lines.length} more note(s)`);
      break;
    }
    lines.push(line);
    total += line.length;
  }
  return lines.join('\n');
}

export function buildNotesContext(notes: Note[], maxChars = 14000): string {
  let total = 0;
  const blocks: string[] = [];
  for (const n of notes) {
    const body = getNotePlainText(n).slice(0, 1800);
    const checklistNote =
      n.isChecklist && n.checklistItems.length > 0
        ? ` | Open items: ${n.checklistItems.filter((i) => !i.checked).length}/${n.checklistItems.length}`
        : '';
    const meta = `[ID: ${n.id}] Title: ${n.title || 'Untitled'} | Labels: ${n.labels.join(', ') || 'none'} | Updated: ${n.updatedAt.slice(0, 10)}${n.isPinned ? ' | Pinned' : ''}${checklistNote}`;
    const block = `${meta}\n${body}\n---`;
    if (total + block.length > maxChars) {
      // Allow a truncated preview for the very first note if it exceeds budget
      if (blocks.length === 0) {
        blocks.push(block.slice(0, maxChars));
      }
      break;
    }
    blocks.push(block);
    total += block.length;
  }
  return blocks.join('\n');
}
