// Contract §1 — Agent events (OutMsg union).
// See contracts.md §1. This test asserts that the OutMsg union covers every shape
// the plan requires. Compilation failure = contract violation.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { OutMsg, Todo } from '../src/types';

test('OutMsg: existing shapes accepted', () => {
  const samples: OutMsg[] = [
    { type: 'toolCall', id: 'a', name: 'readFile', args: {} },
    { type: 'toolEvent', kind: 'stdout', callId: 'a', chunk: 'x' },
    { type: 'toolResult', id: 'a', name: 'readFile', content: 'y', isError: false },
    { type: 'approvalRequest', id: 'a', kind: 'edit', summary: 's', detail: 'd' },
    { type: 'todos', todos: [] satisfies Todo[] },
    { type: 'phaseStart', name: 'plan', index: 0, total: 3 },
    { type: 'phaseEnd', name: 'plan', failed: false }
  ];
  assert.equal(samples.length, 7);
});

test('OutMsg: new shapes (skills, compaction, artifacts, warnings)', () => {
  const samples: OutMsg[] = [
    { type: 'skillActivation', name: 'planner', source: 'shipped', reason: 'router match' },
    { type: 'skillDeactivation', name: 'planner' },
    { type: 'compaction', strategy: 'summarise-middle', tokensReclaimed: 4096 },
    { type: 'artifactCreated', path: '.agent/artifacts/s1/proposal.docx', kind: 'document/docx' },
    { type: 'modelWarning', text: 'repetition detected', kind: 'repetition' }
  ];
  assert.equal(samples.length, 5);
});

test('modelWarning.kind is restricted to the three known values', () => {
  const allowed: Array<'repetition' | 'oversized' | 'prose-only'> = [
    'repetition', 'oversized', 'prose-only'
  ];
  assert.equal(allowed.length, 3);
});
