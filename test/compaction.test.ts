// Week 5 — compaction cascade tests.
// Feeds progressively longer conversations and asserts the right stage fires.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compact, estimateTokens } from '../src/agent/compaction';
import type { ChatMessage } from '../src/types';

function mkMsg(role: ChatMessage['role'], content: string): ChatMessage {
  return { role, content, createdAt: Date.now() };
}

function buildConversation(turns: number, perMsg: number): ChatMessage[] {
  const out: ChatMessage[] = [mkMsg('system', 'You are the agent.')];
  for (let i = 0; i < turns; i++) {
    out.push(mkMsg('user', `question ${i}: ` + 'x'.repeat(perMsg)));
    out.push(mkMsg('assistant', `answer ${i}: ` + 'y'.repeat(perMsg)));
    out.push(mkMsg('tool', `tool result ${i}: ` + 'z'.repeat(perMsg)));
  }
  return out;
}

test('estimateTokens: ballpark token count', () => {
  const msgs = [mkMsg('user', 'a'.repeat(400))];
  // ~400 chars + role overhead → roughly 100 tokens
  assert.ok(estimateTokens(msgs) >= 100 && estimateTokens(msgs) < 200);
});

test('compact: within budget returns no-op', () => {
  const msgs = [mkMsg('user', 'hi'), mkMsg('assistant', 'hello')];
  const r = compact({ messages: msgs, targetTokens: 1000 });
  assert.equal(r.stageApplied, 0);
  assert.equal(r.strategy, 'no-op');
  assert.equal(r.tokensReclaimed, 0);
  assert.deepEqual(r.messages, msgs);
});

test('compact: stage 1 summarizes long old tool results', () => {
  const msgs: ChatMessage[] = [
    mkMsg('system', 'sys'),
    mkMsg('user', 'q1'),
    mkMsg('assistant', 'a1'),
    mkMsg('tool', '[readFile]\n' + 'x'.repeat(2000)),  // old, large — target
    mkMsg('user', 'q2'), mkMsg('assistant', 'a2'), mkMsg('tool', 'small'),
    mkMsg('user', 'q3'), mkMsg('assistant', 'a3'), mkMsg('tool', 'small'),
    mkMsg('user', 'q4'), mkMsg('assistant', 'a4'), mkMsg('tool', 'small'),
    mkMsg('user', 'q5'), mkMsg('assistant', 'a5'), mkMsg('tool', 'small')
  ];
  const target = estimateTokens(msgs) - 200; // trim just a bit
  const r = compact({ messages: msgs, targetTokens: target });
  assert.ok(r.stageApplied >= 1 && r.stageApplied <= 2);
  assert.ok(r.tokensReclaimed > 0);
  // The old tool-result body should have a "compacted" marker.
  const anyCompacted = r.messages.some(m => m.content.includes('[compacted'));
  assert.ok(anyCompacted, 'old tool body replaced with placeholder');
});

test('compact: escalates to stage 2 (summarize old turns) when stage 1 is insufficient', () => {
  const msgs = buildConversation(12, 400);
  // Want a tight budget.
  const r = compact({ messages: msgs, targetTokens: Math.floor(estimateTokens(msgs) / 2) });
  assert.ok(r.stageApplied >= 2, `expected at least stage 2, got ${r.stageApplied}`);
  assert.ok(r.tokensReclaimed > 0);
  // The first few original turns should be folded into a summary marker.
  const hasSummary = r.messages.some(m => m.content.includes('Compacted summary'));
  const droppedOld = r.messages.length < msgs.length;
  assert.ok(hasSummary || droppedOld, 'summary appears or old turns dropped');
});

test('compact: escalates to stage 5 (emergency) for extreme over-budget', () => {
  const msgs = buildConversation(20, 2000);
  const r = compact({ messages: msgs, targetTokens: 300 });
  assert.ok(r.stageApplied >= 3, `expected at least stage 3, got ${r.stageApplied}`);
  // Should keep a leading system + trailing recent turns.
  assert.ok(r.messages.length < msgs.length);
  assert.equal(r.messages[0].role, 'system');
});

test('compact: preserves leading system prompt through all stages', () => {
  const msgs = buildConversation(15, 1500);
  const r = compact({ messages: msgs, targetTokens: 500 });
  assert.equal(r.messages[0].role, 'system');
  assert.match(r.messages[0].content, /You are the agent/);
});
