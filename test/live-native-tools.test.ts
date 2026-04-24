// Live end-to-end test: hits a real Ollama server with a real model and
// verifies that native tool calling works through the full stack
// (gemmaClient + agent.ts).
//
// Gated behind the GEMMA_LIVE=1 env var so CI / normal `npm test` runs stay
// hermetic. Run manually with:
//
//   GEMMA_LIVE=1 GEMMA_MODEL=gemma4:e4b npm test -- --test-name-pattern="live:"
//
// Skips gracefully if Ollama is unreachable so developers who haven't set up
// a local server don't see spurious failures.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { streamChat, type ToolForRequest } from '../src/gemmaClient';
import { runAgentTurn } from '../src/agent/agent';
import { _resetForTests, registerTool, type ToolDefinition } from '../src/agent/toolRegistry';
import { Approvals } from '../src/agent/approvals';
import { finishTool } from '../src/agent/tools/finish';

const ENABLED = process.env.GEMMA_LIVE === '1';
const ENDPOINT = process.env.GEMMA_LIVE_ENDPOINT ?? 'http://127.0.0.1:11434';
const MODEL = process.env.GEMMA_MODEL ?? 'gemma4:e4b';

let available = false;

before(async () => {
  if (!ENABLED) return;
  try {
    const res = await fetch(`${ENDPOINT}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return;
    const body = (await res.json()) as { models?: Array<{ name: string }> };
    available = !!body.models?.some(m => m.name === MODEL);
    if (!available) {
      // eslint-disable-next-line no-console
      console.log(`live: model ${MODEL} not installed on ${ENDPOINT}; skipping live tests`);
    }
  } catch {
    // Server not reachable — skip.
    available = false;
  }
});

test('live: gemmaClient sends tools to Ollama and parses native tool_calls', { skip: !ENABLED }, async t => {
  if (!available) return t.skip('Ollama or model unavailable');

  const tools: ToolForRequest[] = [{
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Write content to a file',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'file path' },
          content: { type: 'string', description: 'content to write' }
        },
        required: ['path', 'content']
      }
    }
  }];

  const collected: string[] = [];
  const result = await streamChat({
    endpoint: ENDPOINT,
    apiStyle: 'ollama',
    model: MODEL,
    temperature: 0.1,
    topP: 0.9,
    numCtx: 8192,
    messages: [
      { role: 'user', content: 'Create a file at test.txt containing "hello world". Use the write_file tool.' }
    ],
    signal: AbortSignal.timeout(180_000),
    tools,
    onToken: t => collected.push(t)
  });

  assert.ok(result.nativeToolCalls && result.nativeToolCalls.length > 0, `expected nativeToolCalls, got text=${JSON.stringify(result.text.slice(0, 200))}`);
  const call = result.nativeToolCalls[0];
  assert.equal(call.name, 'write_file');
  const args = call.arguments as { path?: string; content?: string };
  assert.equal(typeof args.path, 'string', `path is ${typeof args.path}: ${JSON.stringify(args)}`);
  assert.equal(typeof args.content, 'string');
});

test('live: agent loop dispatches native tool call and reaches finish', { skip: !ENABLED }, async t => {
  if (!available) return t.skip('Ollama or model unavailable');

  _resetForTests();
  registerTool(finishTool);

  let fileContent = '';
  let filePath = '';
  const writeFile: ToolDefinition = {
    name: 'writeFile',
    description: 'Write content to a file',
    schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        content: { type: 'string' }
      },
      required: ['path', 'content']
    },
    provider: 'core',
    requiresApproval: false,
    handler: async args => {
      const a = args as { path?: string; content?: string };
      filePath = a.path ?? '';
      fileContent = a.content ?? '';
      return { content: `wrote ${fileContent.length} bytes to ${filePath}`, isError: false };
    }
  };
  registerTool(writeFile);

  const r = await runAgentTurn({
    message: 'Write the text "hello agent" to a file named greeting.txt, then call finish with summary "wrote greeting.txt".',
    history: [],
    workspaceRoot: process.cwd(),
    sessionId: 'live-smoke',
    signal: AbortSignal.timeout(240_000),
    emit: () => {},
    approvals: new Approvals(() => undefined),
    streamConfig: {
      endpoint: ENDPOINT,
      apiStyle: 'ollama',
      model: MODEL,
      temperature: 0.1,
      topP: 0.9,
      numCtx: 8192
    },
    maxIterations: 5,
    permissionMode: 'yolo'
  });

  assert.equal(filePath, 'greeting.txt', `expected greeting.txt, got ${filePath}`);
  assert.match(fileContent, /hello/i, `expected hello in content, got "${fileContent}"`);
  assert.equal(r.finished, true, `agent did not reach finish — finalText: ${r.finalText.slice(0, 300)}`);
});
