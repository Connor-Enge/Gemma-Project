// Context compaction — Week 5.
//
// 5-stage cascade, applied in order of least → most destructive, stopping as
// soon as the budget is met. Callers hand us a message list and a token target;
// we return a new list plus a `strategy` label and estimated `tokensReclaimed`
// suitable for the `compaction` OutMsg event.
//
// Stages:
//   1. Summarize old tool results (>N turns back) — replace large bodies with
//      "[tool X returned 1.2 KiB]" placeholders.
//   2. Summarize the oldest third of user/assistant pairs into a single bullet
//      list capturing the salient decisions.
//   3. Drop the oldest third of user/assistant/tool triples entirely.
//   4. Drop any non-canonical system messages (everything after the first
//      system turn, which is the agent's tool-calling contract).
//   5. Emergency: keep only the last 3 turns.
//
// Token estimation is the same 4-char heuristic used elsewhere. Precise enough
// for compaction triggers; a proper tokenizer isn't worth the dependency cost.

import type { ChatMessage } from '../types';

export interface CompactionInput {
  messages: ChatMessage[];
  /** Budget in approximate tokens. Compaction stops once messages fit under it. */
  targetTokens: number;
}

export interface CompactionResult {
  messages: ChatMessage[];
  strategy: string;
  tokensReclaimed: number;
  stageApplied: 0 | 1 | 2 | 3 | 4 | 5;
}

const TOOL_RESULT_SUMMARY_THRESHOLD_CHARS = 500;
/** Turns within this many of the most recent are left fully intact. */
const KEEP_RECENT_TURNS = 4;
/** Stage 5 emergency fallback. */
const EMERGENCY_KEEP_TURNS = 3;

export function estimateTokens(messages: ChatMessage[]): number {
  let chars = 0;
  for (const m of messages) chars += m.content.length + m.role.length + 4;
  return Math.ceil(chars / 4);
}

export function compact(input: CompactionInput): CompactionResult {
  const originalTokens = estimateTokens(input.messages);
  if (originalTokens <= input.targetTokens) {
    return { messages: input.messages, strategy: 'no-op', tokensReclaimed: 0, stageApplied: 0 };
  }

  const stages: Array<{ name: string; fn: (msgs: ChatMessage[]) => ChatMessage[] }> = [
    { name: 'summarize-old-tool-results', fn: stage1_summarizeOldToolResults },
    { name: 'summarize-old-turns',        fn: stage2_summarizeOldTurns },
    { name: 'drop-old-turns',             fn: stage3_dropOldTurns },
    { name: 'drop-aux-system',            fn: stage4_dropAuxSystem },
    { name: 'emergency-keep-last-3',      fn: stage5_emergencyKeepLast }
  ];

  let current = input.messages;
  for (let i = 0; i < stages.length; i++) {
    current = stages[i].fn(current);
    const t = estimateTokens(current);
    if (t <= input.targetTokens) {
      return {
        messages: current,
        strategy: stages[i].name,
        tokensReclaimed: originalTokens - t,
        stageApplied: (i + 1) as CompactionResult['stageApplied']
      };
    }
  }

  // Even stage 5 didn't fit — return what we have, the agent should surface a warning.
  return {
    messages: current,
    strategy: 'emergency-keep-last-3',
    tokensReclaimed: originalTokens - estimateTokens(current),
    stageApplied: 5
  };
}

// ─── Stage 1 ─────────────────────────────────────────────────────────

function stage1_summarizeOldToolResults(messages: ChatMessage[]): ChatMessage[] {
  const cutoff = findUserTurnCutoff(messages, KEEP_RECENT_TURNS);
  return messages.map((m, idx) => {
    if (idx >= cutoff) return m;
    if (m.role !== 'tool') return m;
    if (m.content.length < TOOL_RESULT_SUMMARY_THRESHOLD_CHARS) return m;
    const header = extractToolHeader(m.content);
    return {
      ...m,
      content: `${header}\n[compacted: ${m.content.length} chars dropped]`
    };
  });
}

function extractToolHeader(content: string): string {
  const first = content.split('\n', 1)[0] || '';
  return first.slice(0, 120);
}

// ─── Stage 2 ─────────────────────────────────────────────────────────

function stage2_summarizeOldTurns(messages: ChatMessage[]): ChatMessage[] {
  const systemLeading = leadingSystemPrefix(messages);
  const body = messages.slice(systemLeading.length);
  if (body.length < 6) return messages;

  const thirdCut = Math.floor(body.length / 3);
  const toSummarize = body.slice(0, thirdCut);
  const kept = body.slice(thirdCut);

  const bullets: string[] = [];
  for (const m of toSummarize) {
    const short = m.content.replace(/\s+/g, ' ').slice(0, 140);
    const tag = m.role === 'tool' ? 'tool' : m.role;
    bullets.push(`- [${tag}] ${short}`);
  }

  const summary: ChatMessage = {
    role: 'system',
    content: `[Compacted summary of earlier conversation, ${toSummarize.length} messages]\n${bullets.join('\n')}`,
    createdAt: toSummarize[0]?.createdAt
  };

  return [...systemLeading, summary, ...kept];
}

// ─── Stage 3 ─────────────────────────────────────────────────────────

function stage3_dropOldTurns(messages: ChatMessage[]): ChatMessage[] {
  const systemLeading = leadingSystemPrefix(messages);
  const body = messages.slice(systemLeading.length);
  if (body.length < 6) return messages;
  const thirdCut = Math.floor(body.length / 3);
  return [...systemLeading, ...body.slice(thirdCut)];
}

// ─── Stage 4 ─────────────────────────────────────────────────────────

function stage4_dropAuxSystem(messages: ChatMessage[]): ChatMessage[] {
  // Keep only the FIRST contiguous system prefix; drop any later system
  // messages (compaction summaries from stage 2, skill hints, etc.).
  const systemLeading = leadingSystemPrefix(messages);
  const tail = messages.slice(systemLeading.length);
  return [...systemLeading, ...tail.filter(m => m.role !== 'system')];
}

// ─── Stage 5 ─────────────────────────────────────────────────────────

function stage5_emergencyKeepLast(messages: ChatMessage[]): ChatMessage[] {
  const systemLeading = leadingSystemPrefix(messages);
  const body = messages.slice(systemLeading.length);
  // Count backwards from the end, keep EMERGENCY_KEEP_TURNS user turns and
  // everything after each.
  let kept = 0;
  let idx = body.length;
  while (idx > 0 && kept < EMERGENCY_KEEP_TURNS) {
    idx--;
    if (body[idx].role === 'user') kept++;
  }
  const tail = body.slice(idx);
  return [...systemLeading, ...tail];
}

// ─── Helpers ─────────────────────────────────────────────────────────

function leadingSystemPrefix(messages: ChatMessage[]): ChatMessage[] {
  const prefix: ChatMessage[] = [];
  for (const m of messages) {
    if (m.role !== 'system') break;
    prefix.push(m);
  }
  return prefix;
}

/** Index into `messages` marking the boundary: everything before it is "old".
 *  Returns the index of the (keepRecentTurns)th-most-recent user message. */
function findUserTurnCutoff(messages: ChatMessage[], keepRecentTurns: number): number {
  let userCount = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      userCount++;
      if (userCount === keepRecentTurns) return i;
    }
  }
  return 0;
}
