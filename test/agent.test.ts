import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { runAgentTurn, type StreamConfig } from '../src/agent/agent';
import {
  _resetForTests,
  registerTool,
  type ToolDefinition,
  type ToolResult
} from '../src/agent/toolRegistry';
import { Approvals } from '../src/agent/approvals';
import { finishTool } from '../src/agent/tools/finish';
import type { OutMsg, ChatMessage } from '../src/types';
import type { StreamResult } from '../src/gemmaClient';

const BASE_STREAM: StreamConfig = {
  endpoint: 'http://localhost:11434',
  apiStyle: 'ollama',
  model: 'test',
  temperature: 0,
  topP: 1,
  numCtx: 4096
};

interface MockStreamSetup {
  responses: string[];
  calls: Array<{ messages: ChatMessage[] }>;
  /** Override any StreamResult fields per response (watchdog flags etc). */
  perResponse?: Array<Partial<StreamResult>>;
}

function mockStream(setup: MockStreamSetup) {
  const { responses, calls } = setup;
  let i = 0;
  return async function stream(opts: {
    messages: ChatMessage[];
    onToken: (t: string) => void;
  }): Promise<StreamResult> {
    calls.push({ messages: opts.messages });
    const text = responses[i] ?? '';
    const extras = setup.perResponse?.[i] ?? {};
    i++;
    opts.onToken(text);
    return { text, ...extras };
  };
}

function mkTool(name: string, handler: ToolDefinition['handler'], requiresApproval = false): ToolDefinition {
  return {
    name,
    description: `test tool ${name}`,
    schema: {},
    provider: 'core',
    requiresApproval,
    handler
  };
}

beforeEach(() => _resetForTests());

test('runAgentTurn: no tool calls → returns streamed text, 1 iteration', async () => {
  registerTool(finishTool); // available in prompt but not called
  const events: OutMsg[] = [];
  const approvals = new Approvals(() => undefined);
  const setup: MockStreamSetup = { responses: ['just chatting, no tool call'], calls: [] };

  const r = await runAgentTurn({
    message: 'hi',
    history: [],
    workspaceRoot: process.cwd(),
    sessionId: 's',
    signal: new AbortController().signal,
    emit: e => events.push(e),
    approvals,
    streamConfig: BASE_STREAM,
    maxIterations: 5,
    permissionMode: 'yolo'
  }, mockStream(setup) as never);

  assert.equal(r.iterations, 1);
  assert.equal(r.finished, false);
  assert.match(r.finalText, /just chatting/);
  assert.equal(setup.calls.length, 1);
  const sys = setup.calls[0].messages.find(m => m.role === 'system');
  assert.ok(sys && /tool_call name=/.test(sys.content), 'system prompt mentions tool_call syntax');
});

test('runAgentTurn: executes tool call, then finish', async () => {
  registerTool(finishTool);
  registerTool(mkTool('echo', async args => ({
    content: `echoed ${JSON.stringify(args)}`,
    isError: false
  })));
  const events: OutMsg[] = [];

  const setup: MockStreamSetup = {
    responses: [
      '<tool_call name="echo">{"x":1}</tool_call>',
      '<tool_call name="finish">{"summary":"all done"}</tool_call>'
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
    maxIterations: 10,
    permissionMode: 'yolo'
  }, mockStream(setup) as never);

  assert.equal(r.iterations, 2);
  assert.equal(r.finished, true);
  assert.equal(r.finalText, 'all done');
  const toolCalls = events.filter(e => e.type === 'toolCall');
  assert.equal(toolCalls.length, 2);
  assert.equal((toolCalls[0] as { name: string }).name, 'echo');
  assert.equal((toolCalls[1] as { name: string }).name, 'finish');
  // Second stream call should have seen the tool result in history.
  const msgs2 = setup.calls[1].messages;
  const toolRole = msgs2.find(m => m.role === 'tool');
  assert.ok(toolRole && /echoed/.test(toolRole.content));
});

test('runAgentTurn: approve-all mode prompts for every tool, even read-only', async () => {
  registerTool(finishTool);
  registerTool(mkTool('peek', async () => ({ content: 'ok', isError: false }), /* requiresApproval */ false));
  const approvals = new Approvals(() => undefined);
  // Deny peek, approve finish so the agent can still exit cleanly.
  approvals.request = async req => req.kind === 'finish';

  const setup: MockStreamSetup = {
    responses: [
      '<tool_call name="peek">{}</tool_call>',
      '<tool_call name="finish">{}</tool_call>'
    ],
    calls: []
  };
  const events: OutMsg[] = [];

  const r = await runAgentTurn({
    message: 'go',
    history: [],
    workspaceRoot: process.cwd(),
    sessionId: 's',
    signal: new AbortController().signal,
    emit: e => events.push(e),
    approvals,
    streamConfig: BASE_STREAM,
    maxIterations: 5,
    permissionMode: 'approve-all'
  }, mockStream(setup) as never);

  assert.equal(r.finished, true);
  // Peek was denied because approve-all still prompts for read-only tools.
  const peekResult = events.find(e => e.type === 'toolResult' && 'name' in e && e.name === 'peek');
  assert.ok(peekResult, 'peek toolResult exists');
  assert.equal((peekResult as { isError: boolean }).isError, true);
  assert.match((peekResult as { content: string }).content, /denied approval/);
});

test('runAgentTurn: maxIterations cap emits failed phaseEnd', async () => {
  registerTool(finishTool);
  registerTool(mkTool('loopy', async () => ({ content: 'step', isError: false })));
  const events: OutMsg[] = [];
  const setup: MockStreamSetup = {
    responses: Array.from({ length: 10 }, () => '<tool_call name="loopy">{}</tool_call>'),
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
    maxIterations: 3,
    permissionMode: 'yolo'
  }, mockStream(setup) as never);

  assert.equal(r.iterations, 3);
  assert.equal(r.finished, false);
  const failedEnd = events.find(e => e.type === 'phaseEnd' && 'failed' in e && e.failed);
  assert.ok(failedEnd, 'emits failed phaseEnd on cap');
});

test('runAgentTurn: watchdog signals emit modelWarning events', async () => {
  const events: OutMsg[] = [];
  const setup: MockStreamSetup = {
    responses: ['prose but no tool call here'],
    calls: [],
    perResponse: [{ proseOnly: true, repetition: true }]
  };

  await runAgentTurn({
    message: 'x',
    history: [],
    workspaceRoot: process.cwd(),
    sessionId: 's',
    signal: new AbortController().signal,
    emit: e => events.push(e),
    approvals: new Approvals(() => undefined),
    streamConfig: BASE_STREAM,
    maxIterations: 2,
    permissionMode: 'yolo'
  }, mockStream(setup) as never);

  const warns = events.filter(e => e.type === 'modelWarning');
  const kinds = warns.map(w => (w as { kind: string }).kind).sort();
  assert.deepEqual(kinds, ['prose-only', 'repetition']);
});
