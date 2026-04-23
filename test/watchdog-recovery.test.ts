// Week 7+ — watchdog recovery tests.
//
// Each test wires a mock stream that flags a different watchdog on the first
// response(s) and a clean finish() on a later response. The agent must
// (a) emit the matching modelWarning events,
// (b) inject coaching notes and retry,
// (c) eventually settle.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { runAgentTurn, type StreamConfig } from '../src/agent/agent';
import {
  _resetForTests,
  registerTool,
  type ToolDefinition
} from '../src/agent/toolRegistry';
import { Approvals } from '../src/agent/approvals';
import { finishTool } from '../src/agent/tools/finish';
import type { ChatMessage, OutMsg } from '../src/types';
import type { StreamResult } from '../src/gemmaClient';

const BASE_STREAM: StreamConfig = {
  endpoint: 'http://localhost:11434',
  apiStyle: 'ollama',
  model: 'test',
  temperature: 0,
  topP: 1,
  numCtx: 8192
};

interface Setup {
  responses: Array<{ text: string; extras?: Partial<StreamResult> }>;
  calls: Array<{ messages: ChatMessage[] }>;
}

function mockStream(setup: Setup) {
  let i = 0;
  return async function stream(opts: {
    messages: ChatMessage[];
    onToken: (t: string) => void;
  }): Promise<StreamResult> {
    setup.calls.push({ messages: opts.messages });
    const step = setup.responses[i] ?? { text: '' };
    i++;
    opts.onToken(step.text);
    return { text: step.text, ...(step.extras || {}) };
  };
}

function mkTool(name: string, handler: ToolDefinition['handler']): ToolDefinition {
  return {
    name,
    description: `test tool ${name}`,
    schema: {},
    provider: 'core',
    requiresApproval: false,
    handler
  };
}

beforeEach(() => _resetForTests());

test('watchdog repetition: coaches + retries, eventually finishes', async () => {
  registerTool(finishTool);
  const events: OutMsg[] = [];
  const setup: Setup = {
    responses: [
      { text: 'loop loop loop', extras: { repetition: true } },
      { text: '<tool_call name="finish">{"summary":"ok"}</tool_call>' }
    ],
    calls: []
  };
  const r = await runAgentTurn({
    message: 'go',
    history: [],
    workspaceRoot: process.cwd(),
    sessionId: 's',
    signal: new AbortController().signal,
    emit: e => events.push(e),
    approvals: new Approvals(() => undefined),
    streamConfig: BASE_STREAM,
    maxIterations: 4,
    permissionMode: 'yolo'
  }, mockStream(setup) as never);

  assert.equal(r.finished, true);
  assert.equal(r.iterations, 2);
  const warns = events.filter(e => e.type === 'modelWarning');
  assert.equal(warns.length, 1);
  assert.equal((warns[0] as { kind: string }).kind, 'repetition');
  // Second iteration's messages should include the injected coaching note.
  const secondMessages = setup.calls[1].messages;
  const note = secondMessages.find(m => m.role === 'system' && m.content.includes('repeating the same content'));
  assert.ok(note, 'coaching note injected');
});

test('watchdog repetition: exhausted recovery → accept degraded output', async () => {
  registerTool(finishTool);
  const events: OutMsg[] = [];
  const setup: Setup = {
    // 4 repetition responses — recovery limit is 2 so should break at the 3rd.
    responses: Array.from({ length: 4 }, () => ({
      text: 'repeat repeat',
      extras: { repetition: true }
    })),
    calls: []
  };
  const r = await runAgentTurn({
    message: 'go',
    history: [],
    workspaceRoot: process.cwd(),
    sessionId: 's',
    signal: new AbortController().signal,
    emit: e => events.push(e),
    approvals: new Approvals(() => undefined),
    streamConfig: BASE_STREAM,
    maxIterations: 10,
    permissionMode: 'yolo'
  }, mockStream(setup) as never);

  assert.equal(r.finished, false);
  // Recovery limit (2) + initial = at most 3 iterations before giving up.
  assert.ok(r.iterations <= 3, `expected ≤3 iterations, got ${r.iterations}`);
  assert.match(r.finalText, /repetition loop, recovery exhausted|repeat repeat/);
});

test('watchdog oversized: coaches once + retries', async () => {
  registerTool(finishTool);
  const setup: Setup = {
    responses: [
      { text: '<tool_call name="writeFile">{"path":"', extras: { oversized: true } },
      { text: '<tool_call name="finish">{}</tool_call>' }
    ],
    calls: []
  };
  const r = await runAgentTurn({
    message: 'write a huge file',
    history: [],
    workspaceRoot: process.cwd(),
    sessionId: 's',
    signal: new AbortController().signal,
    emit: () => undefined,
    approvals: new Approvals(() => undefined),
    streamConfig: BASE_STREAM,
    maxIterations: 4,
    permissionMode: 'yolo'
  }, mockStream(setup) as never);

  assert.equal(r.finished, true);
  assert.equal(r.iterations, 2);
  const note = setup.calls[1].messages.find(m =>
    m.role === 'system' && m.content.includes('tool call grew too large')
  );
  assert.ok(note, 'split-task coaching injected');
});

test('watchdog proseOnly: coaches up to 2 times then accepts', async () => {
  registerTool(finishTool);
  const setup: Setup = {
    responses: [
      { text: 'prose 1', extras: { proseOnly: true } },
      { text: 'prose 2', extras: { proseOnly: true } },
      { text: 'prose 3', extras: { proseOnly: true } }
    ],
    calls: []
  };
  const r = await runAgentTurn({
    message: 'chat',
    history: [],
    workspaceRoot: process.cwd(),
    sessionId: 's',
    signal: new AbortController().signal,
    emit: () => undefined,
    approvals: new Approvals(() => undefined),
    streamConfig: BASE_STREAM,
    maxIterations: 5,
    permissionMode: 'yolo'
  }, mockStream(setup) as never);

  // After 2 recoveries, the 3rd proseOnly gets accepted as final text.
  assert.equal(r.finished, false);
  assert.equal(r.iterations, 3);
  assert.equal(r.finalText, 'prose 3');
});

test('watchdog totalTimeout: one recovery then accept', async () => {
  const setup: Setup = {
    responses: [
      { text: 'slow response', extras: { timedOut: 'total' } },
      { text: 'slow response 2', extras: { timedOut: 'total' } }
    ],
    calls: []
  };
  const r = await runAgentTurn({
    message: 'x',
    history: [],
    workspaceRoot: process.cwd(),
    sessionId: 's',
    signal: new AbortController().signal,
    emit: () => undefined,
    approvals: new Approvals(() => undefined),
    streamConfig: BASE_STREAM,
    maxIterations: 5,
    permissionMode: 'yolo'
  }, mockStream(setup) as never);

  assert.equal(r.iterations, 2);
  assert.match(r.finalText, /timed out, recovery exhausted|slow response/);
});
