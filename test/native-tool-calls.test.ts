// Covers the native tool-calling pathway added on top of the prompt-engineered
// <tool_call> XML path: ToolDefinition → Ollama/OpenAI request shape, server
// tool_calls → ParsedCall, and agent.ts preference for native over XML when
// both are present in a turn.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  runAgentTurn,
  toolDefinitionsToRequest,
  nativeCallsToParsed,
  type StreamConfig
} from '../src/agent/agent';
import {
  _resetForTests,
  registerTool,
  type ToolDefinition
} from '../src/agent/toolRegistry';
import { Approvals } from '../src/agent/approvals';
import { finishTool } from '../src/agent/tools/finish';
import type { OutMsg, ChatMessage } from '../src/types';
import type { StreamResult, NativeToolCall } from '../src/gemmaClient';

const BASE_STREAM: StreamConfig = {
  endpoint: 'http://localhost:11434',
  apiStyle: 'ollama',
  model: 'test',
  temperature: 0,
  topP: 1,
  numCtx: 4096
};

function mkTool(
  name: string,
  handler: ToolDefinition['handler'],
  schema: ToolDefinition['schema'] = { type: 'object', properties: {} }
): ToolDefinition {
  return {
    name,
    description: `test tool ${name}`,
    schema,
    provider: 'core',
    requiresApproval: false,
    handler
  };
}

beforeEach(() => _resetForTests());

// ─── unit: toolDefinitionsToRequest ────────────────────────────────────

test('toolDefinitionsToRequest: produces Ollama/OpenAI schema from registry', () => {
  const echo = mkTool(
    'echo',
    async () => ({ content: '', isError: false }),
    {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text']
    }
  );
  const result = toolDefinitionsToRequest([echo]);
  assert.deepEqual(result, [
    {
      type: 'function',
      function: {
        name: 'echo',
        description: 'test tool echo',
        parameters: {
          type: 'object',
          properties: { text: { type: 'string' } },
          required: ['text']
        }
      }
    }
  ]);
});

test('toolDefinitionsToRequest: empty list → empty array', () => {
  assert.deepEqual(toolDefinitionsToRequest([]), []);
});

test('toolDefinitionsToRequest: missing schema defaults to empty object schema', () => {
  const t: ToolDefinition = {
    name: 'bare',
    description: 'no schema',
    schema: undefined as unknown as ToolDefinition['schema'],
    provider: 'core',
    requiresApproval: false,
    handler: async () => ({ content: '', isError: false })
  };
  const [out] = toolDefinitionsToRequest([t]);
  assert.deepEqual(out.function.parameters, { type: 'object', properties: {} });
});

// ─── unit: nativeCallsToParsed ─────────────────────────────────────────

test('nativeCallsToParsed: preserves server-supplied id when present', () => {
  const calls: NativeToolCall[] = [
    { id: 'srv-xyz', name: 'writeFile', arguments: { path: 'a.txt', content: 'hi' } }
  ];
  const parsed = nativeCallsToParsed(calls, 'n1');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, 'srv-xyz');
  assert.equal(parsed[0].name, 'writeFile');
  assert.deepEqual(parsed[0].args, { path: 'a.txt', content: 'hi' });
});

test('nativeCallsToParsed: synthesizes id when server omits one', () => {
  const calls: NativeToolCall[] = [
    { name: 'a', arguments: {} },
    { name: 'b', arguments: {} }
  ];
  const parsed = nativeCallsToParsed(calls, 'n3');
  assert.equal(parsed[0].id, 'n3-1');
  assert.equal(parsed[1].id, 'n3-2');
});

test('nativeCallsToParsed: undefined/empty input → empty array', () => {
  assert.deepEqual(nativeCallsToParsed(undefined, 'x'), []);
  assert.deepEqual(nativeCallsToParsed([], 'x'), []);
});

test('nativeCallsToParsed: raw carries stringified args for downstream logging', () => {
  const [p] = nativeCallsToParsed([{ name: 't', arguments: { k: 1 } }], 'n');
  assert.equal(typeof p.raw, 'string');
  assert.equal(JSON.parse(p.raw).k, 1);
});

// ─── integration: agent loop honors nativeToolCalls ─────────────────────

test('runAgentTurn: uses nativeToolCalls when stream returns them (XML is ignored)', async () => {
  registerTool(finishTool);
  let echoed: unknown = null;
  registerTool(mkTool('echo', async args => {
    echoed = args;
    return { content: `echoed: ${JSON.stringify(args)}`, isError: false };
  }));

  const events: OutMsg[] = [];
  const approvals = new Approvals(() => undefined);

  // First stream: returns a native tool_call for echo.
  // Second stream: returns a native tool_call for finish.
  let call = 0;
  const stream = async (opts: { messages: ChatMessage[]; onToken: (t: string) => void; tools?: unknown }): Promise<StreamResult> => {
    call++;
    if (call === 1) {
      return {
        text: 'ok, calling echo',
        nativeToolCalls: [{ id: 'srv-1', name: 'echo', arguments: { text: 'hello' } }]
      };
    }
    return {
      text: '',
      nativeToolCalls: [{ id: 'srv-2', name: 'finish', arguments: { summary: 'done' } }]
    };
  };

  const r = await runAgentTurn({
    message: 'test',
    history: [],
    workspaceRoot: process.cwd(),
    sessionId: 's',
    signal: new AbortController().signal,
    emit: e => events.push(e),
    approvals,
    streamConfig: BASE_STREAM,
    maxIterations: 5,
    permissionMode: 'yolo'
  }, stream as never);

  assert.equal(r.finished, true);
  assert.equal(r.finalText, 'done');
  assert.deepEqual(echoed, { text: 'hello' });
});

test('runAgentTurn: passes serialized tools to stream() when tools are registered', async () => {
  registerTool(finishTool);
  registerTool(mkTool(
    'echo',
    async () => ({ content: 'ok', isError: false }),
    { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }
  ));

  let seenTools: unknown = null;
  const stream = async (opts: { messages: ChatMessage[]; onToken: (t: string) => void; tools?: unknown }): Promise<StreamResult> => {
    seenTools = opts.tools;
    return {
      text: '',
      nativeToolCalls: [{ name: 'finish', arguments: { summary: 'quick exit' } }]
    };
  };

  await runAgentTurn({
    message: 'go',
    history: [],
    workspaceRoot: process.cwd(),
    sessionId: 's',
    signal: new AbortController().signal,
    emit: () => {},
    approvals: new Approvals(() => undefined),
    streamConfig: BASE_STREAM,
    maxIterations: 3,
    permissionMode: 'yolo'
  }, stream as never);

  assert.ok(Array.isArray(seenTools), 'tools should be forwarded to stream()');
  const tools = seenTools as Array<{ type: string; function: { name: string; parameters: unknown } }>;
  const names = tools.map(t => t.function.name).sort();
  assert.ok(names.includes('echo'), 'echo tool forwarded');
  assert.ok(names.includes('finish'), 'finish tool forwarded');
  const echo = tools.find(t => t.function.name === 'echo');
  assert.equal(echo?.type, 'function');
  assert.deepEqual(echo?.function.parameters, {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text']
  });
});

test('runAgentTurn: falls back to XML parse when stream omits nativeToolCalls', async () => {
  registerTool(finishTool);
  registerTool(mkTool('echo', async () => ({ content: 'ok', isError: false })));

  let call = 0;
  const stream = async (opts: { messages: ChatMessage[]; onToken: (t: string) => void; tools?: unknown }): Promise<StreamResult> => {
    call++;
    if (call === 1) {
      // No nativeToolCalls — only XML. Agent must still dispatch via XML parser.
      return {
        text: '<tool_call name="echo">{"text":"hi"}</tool_call>'
      };
    }
    return {
      text: '<tool_call name="finish">{"summary":"xml path works"}</tool_call>'
    };
  };

  const r = await runAgentTurn({
    message: 'test xml fallback',
    history: [],
    workspaceRoot: process.cwd(),
    sessionId: 's',
    signal: new AbortController().signal,
    emit: () => {},
    approvals: new Approvals(() => undefined),
    streamConfig: BASE_STREAM,
    maxIterations: 3,
    permissionMode: 'yolo'
  }, stream as never);

  assert.equal(r.finished, true);
  assert.equal(r.finalText, 'xml path works');
});

test('runAgentTurn: prefers native over XML when both arrive in the same response', async () => {
  registerTool(finishTool);
  const seen: string[] = [];
  registerTool(mkTool('nativeOnly', async () => { seen.push('native'); return { content: 'n', isError: false }; }));
  registerTool(mkTool('xmlOnly', async () => { seen.push('xml'); return { content: 'x', isError: false }; }));

  let call = 0;
  const stream = async (opts: { messages: ChatMessage[]; onToken: (t: string) => void; tools?: unknown }): Promise<StreamResult> => {
    call++;
    if (call === 1) {
      // Model emitted both — native in structured channel, XML in prose.
      // Agent must execute native and ignore XML to avoid double-dispatch.
      return {
        text: 'thinking... <tool_call name="xmlOnly">{}</tool_call>',
        nativeToolCalls: [{ name: 'nativeOnly', arguments: {} }]
      };
    }
    return {
      text: '',
      nativeToolCalls: [{ name: 'finish', arguments: { summary: 'done' } }]
    };
  };

  await runAgentTurn({
    message: 'dual',
    history: [],
    workspaceRoot: process.cwd(),
    sessionId: 's',
    signal: new AbortController().signal,
    emit: () => {},
    approvals: new Approvals(() => undefined),
    streamConfig: BASE_STREAM,
    maxIterations: 3,
    permissionMode: 'yolo'
  }, stream as never);

  assert.deepEqual(seen, ['native'], 'only native path executes when both are present');
});

test('runAgentTurn: unknown native tool surfaces as tool error without crashing', async () => {
  registerTool(finishTool);

  const events: OutMsg[] = [];
  let call = 0;
  const stream = async (opts: { messages: ChatMessage[]; onToken: (t: string) => void; tools?: unknown }): Promise<StreamResult> => {
    call++;
    if (call === 1) {
      return {
        text: '',
        nativeToolCalls: [{ name: 'doesNotExist', arguments: {} }]
      };
    }
    return { text: '', nativeToolCalls: [{ name: 'finish', arguments: { summary: 'recovered' } }] };
  };

  const r = await runAgentTurn({
    message: 'unknown tool',
    history: [],
    workspaceRoot: process.cwd(),
    sessionId: 's',
    signal: new AbortController().signal,
    emit: e => events.push(e),
    approvals: new Approvals(() => undefined),
    streamConfig: BASE_STREAM,
    maxIterations: 3,
    permissionMode: 'yolo'
  }, stream as never);

  assert.equal(r.finished, true, 'agent recovers and reaches finish');
  const errResult = events.find(e => e.type === 'toolResult' && 'isError' in e && e.isError && 'name' in e && e.name === 'doesNotExist');
  assert.ok(errResult, 'unknown tool produces an error toolResult event');
});
