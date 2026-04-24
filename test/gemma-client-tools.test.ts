// HTTP-level tests for gemmaClient's tool-calling support. Uses a real
// loopback http.Server on an ephemeral port so we exercise the full
// request/stream/response path (including URL building, header handling,
// NDJSON/SSE parsing) without needing Ollama or llama.cpp running.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';

import { streamChat, type ToolForRequest } from '../src/gemmaClient';

interface StartedServer {
  server: Server;
  endpoint: string;
  /** Awaits the first incoming request, returns its parsed body. */
  awaitRequest: () => Promise<{ method: string; path: string; body: unknown }>;
  /** Close the server AND forcibly destroy any lingering sockets so the node:test
   *  worker can exit cleanly. `server.close()` alone only stops accepting new
   *  connections; keep-alive sockets would otherwise keep the loop alive. */
  shutdown: () => Promise<void>;
}

/** Spin up a tiny HTTP server that responds to /api/chat or /v1/chat/completions
 *  with the given string. Captures the request body for assertions. */
async function startFake(respondWith: string, contentType = 'application/x-ndjson'): Promise<StartedServer> {
  let resolveReq: (v: { method: string; path: string; body: unknown }) => void;
  const reqPromise = new Promise<{ method: string; path: string; body: unknown }>(r => { resolveReq = r; });

  const openSockets = new Set<import('node:net').Socket>();
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', c => (raw += c));
    req.on('end', () => {
      let parsed: unknown = raw;
      try { parsed = JSON.parse(raw); } catch { /* leave raw */ }
      resolveReq({ method: req.method ?? 'GET', path: req.url ?? '', body: parsed });

      res.writeHead(200, {
        'Content-Type': contentType,
        'Transfer-Encoding': 'chunked',
        'Connection': 'close'
      });
      // Send the response in two chunks to exercise the streaming parser.
      const mid = Math.floor(respondWith.length / 2);
      res.write(respondWith.slice(0, mid));
      setTimeout(() => {
        res.write(respondWith.slice(mid));
        res.end();
      }, 5);
    });
  });
  // Track every socket so shutdown can destroy them. Keep-alive connections
  // from the client (including gemmaClient's HTTP agent) would otherwise
  // outlive server.close() and wedge the event loop.
  server.on('connection', s => {
    openSockets.add(s);
    s.on('close', () => openSockets.delete(s));
  });
  // .unref() the server so it doesn't hold the event loop open even if a test
  // forgets to call shutdown. Defensive — proper shutdown is still expected.
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  server.unref();
  const addr = server.address() as AddressInfo;
  const endpoint = `http://127.0.0.1:${addr.port}`;

  const shutdown = async (): Promise<void> => {
    for (const s of openSockets) s.destroy();
    openSockets.clear();
    await new Promise<void>(resolve => server.close(() => resolve()));
  };

  return { server, endpoint, awaitRequest: () => reqPromise, shutdown };
}

function baseOpts(endpoint: string, apiStyle: 'ollama' | 'openai', tools?: ToolForRequest[]) {
  return {
    endpoint,
    apiStyle,
    model: 'test-model',
    temperature: 0,
    topP: 1,
    numCtx: 4096,
    messages: [{ role: 'user' as const, content: 'hi' }],
    signal: new AbortController().signal,
    tools,
    onToken: () => {}
  };
}

// ─── Ollama /api/chat ───────────────────────────────────────────────────

test('streamOllama: includes tools in /api/chat request body when provided', async () => {
  const ndjson =
    JSON.stringify({ message: { content: 'hello' } }) + '\n' +
    JSON.stringify({ done: true, prompt_eval_count: 5, eval_count: 2 }) + '\n';
  const { endpoint, awaitRequest, shutdown } = await startFake(ndjson);

  const tools: ToolForRequest[] = [{
    type: 'function',
    function: { name: 'writeFile', description: 'w', parameters: { type: 'object', properties: {} } }
  }];

  try {
    const result = await streamChat(baseOpts(endpoint, 'ollama', tools));
    const req = await awaitRequest();

    assert.equal(req.method, 'POST');
    assert.equal(req.path, '/api/chat');
    const body = req.body as Record<string, unknown>;
    assert.equal(body.model, 'test-model');
    assert.equal(body.stream, true);
    assert.deepEqual(body.tools, tools);
    assert.equal(result.text, 'hello');
    assert.equal(result.inputTokens, 5);
    assert.equal(result.outputTokens, 2);
  } finally {
    await shutdown();
  }
});

test('streamOllama: omits tools field when none provided', async () => {
  const ndjson =
    JSON.stringify({ message: { content: 'ok' } }) + '\n' +
    JSON.stringify({ done: true }) + '\n';
  const { endpoint, awaitRequest, shutdown } = await startFake(ndjson);

  try {
    await streamChat(baseOpts(endpoint, 'ollama'));
    const req = await awaitRequest();
    const body = req.body as Record<string, unknown>;
    assert.equal('tools' in body, false, 'request body has no tools field when none supplied');
  } finally {
    await shutdown();
  }
});

test('streamOllama: surfaces native tool_calls from NDJSON on StreamResult', async () => {
  const ndjson =
    JSON.stringify({ message: { content: '' } }) + '\n' +
    JSON.stringify({
      message: {
        content: '',
        tool_calls: [
          { id: 'srv-1', function: { name: 'echo', arguments: { text: 'hi' } } }
        ]
      }
    }) + '\n' +
    JSON.stringify({ done: true }) + '\n';
  const { endpoint, shutdown } = await startFake(ndjson);

  const tools: ToolForRequest[] = [{
    type: 'function',
    function: { name: 'echo', description: 'e', parameters: { type: 'object', properties: {} } }
  }];

  try {
    const result = await streamChat(baseOpts(endpoint, 'ollama', tools));
    assert.ok(result.nativeToolCalls, 'nativeToolCalls present');
    assert.equal(result.nativeToolCalls!.length, 1);
    assert.equal(result.nativeToolCalls![0].name, 'echo');
    assert.equal(result.nativeToolCalls![0].id, 'srv-1');
    assert.deepEqual(result.nativeToolCalls![0].arguments, { text: 'hi' });
  } finally {
    await shutdown();
  }
});

test('streamOllama: tool_call with string-encoded arguments is parsed to object', async () => {
  // Some Ollama builds / OpenAI-translating proxies emit arguments as a
  // stringified JSON rather than an object. We normalize.
  const ndjson =
    JSON.stringify({
      message: {
        tool_calls: [
          { function: { name: 'writeFile', arguments: '{"path":"a.txt","content":"hi"}' } }
        ]
      }
    }) + '\n' +
    JSON.stringify({ done: true }) + '\n';
  const { endpoint, shutdown } = await startFake(ndjson);

  try {
    const result = await streamChat(baseOpts(endpoint, 'ollama'));
    assert.ok(result.nativeToolCalls);
    assert.deepEqual(result.nativeToolCalls![0].arguments, { path: 'a.txt', content: 'hi' });
  } finally {
    await shutdown();
  }
});

test('streamOllama: tool_calls split across multiple NDJSON chunks are all captured', async () => {
  const ndjson =
    JSON.stringify({
      message: { tool_calls: [{ function: { name: 't1', arguments: {} } }] }
    }) + '\n' +
    JSON.stringify({
      message: { tool_calls: [{ function: { name: 't2', arguments: {} } }] }
    }) + '\n' +
    JSON.stringify({ done: true }) + '\n';
  const { endpoint, shutdown } = await startFake(ndjson);

  try {
    const result = await streamChat(baseOpts(endpoint, 'ollama'));
    assert.ok(result.nativeToolCalls);
    const names = result.nativeToolCalls!.map(c => c.name).sort();
    assert.deepEqual(names, ['t1', 't2']);
  } finally {
    await shutdown();
  }
});

test('streamOllama: malformed tool_call (missing name) is skipped', async () => {
  const ndjson =
    JSON.stringify({
      message: {
        tool_calls: [
          { function: { arguments: { foo: 'bar' } } },               // no name → skip
          { function: { name: 'ok', arguments: { ok: true } } }      // kept
        ]
      }
    }) + '\n' +
    JSON.stringify({ done: true }) + '\n';
  const { endpoint, shutdown } = await startFake(ndjson);

  try {
    const result = await streamChat(baseOpts(endpoint, 'ollama'));
    assert.equal(result.nativeToolCalls?.length, 1);
    assert.equal(result.nativeToolCalls?.[0].name, 'ok');
  } finally {
    await shutdown();
  }
});

// ─── OpenAI /v1/chat/completions ────────────────────────────────────────

test('streamOpenAI: includes tools in /v1/chat/completions request body', async () => {
  const sse =
    'data: ' + JSON.stringify({ choices: [{ delta: { content: 'hi' } }] }) + '\n\n' +
    'data: [DONE]\n\n';
  const { endpoint, awaitRequest, shutdown } = await startFake(sse, 'text/event-stream');

  const tools: ToolForRequest[] = [{
    type: 'function',
    function: { name: 'echo', description: 'e', parameters: { type: 'object', properties: {} } }
  }];

  try {
    const result = await streamChat(baseOpts(endpoint, 'openai', tools));
    const req = await awaitRequest();
    assert.equal(req.path, '/v1/chat/completions');
    const body = req.body as Record<string, unknown>;
    assert.deepEqual(body.tools, tools);
    assert.equal(result.text, 'hi');
  } finally {
    await shutdown();
  }
});

test('streamOpenAI: parses streamed tool_calls across SSE chunks', async () => {
  // OpenAI streams tool call arguments across multiple `delta.tool_calls`
  // events, keyed by index. We need to accumulate the arguments string and
  // parse once [DONE] arrives.
  const sse =
    'data: ' + JSON.stringify({
      choices: [{ delta: { tool_calls: [{ index: 0, id: 'c_1', function: { name: 'writeFile', arguments: '{"pa' } }] } }]
    }) + '\n\n' +
    'data: ' + JSON.stringify({
      choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"x.txt","content' } }] } }]
    }) + '\n\n' +
    'data: ' + JSON.stringify({
      choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '":"hi"}' } }] } }]
    }) + '\n\n' +
    'data: ' + JSON.stringify({ choices: [{ finish_reason: 'tool_calls' }] }) + '\n\n' +
    'data: [DONE]\n\n';
  const { endpoint, shutdown } = await startFake(sse, 'text/event-stream');

  try {
    const result = await streamChat(baseOpts(endpoint, 'openai'));
    assert.ok(result.nativeToolCalls, 'nativeToolCalls present');
    assert.equal(result.nativeToolCalls!.length, 1);
    const call = result.nativeToolCalls![0];
    assert.equal(call.name, 'writeFile');
    assert.equal(call.id, 'c_1');
    assert.deepEqual(call.arguments, { path: 'x.txt', content: 'hi' });
  } finally {
    await shutdown();
  }
});

test('streamOpenAI: parallel tool_calls on different indices both captured', async () => {
  const sse =
    'data: ' + JSON.stringify({
      choices: [{ delta: { tool_calls: [
        { index: 0, id: 'a', function: { name: 't1', arguments: '{}' } },
        { index: 1, id: 'b', function: { name: 't2', arguments: '{"n":2}' } }
      ] } }]
    }) + '\n\n' +
    'data: [DONE]\n\n';
  const { endpoint, shutdown } = await startFake(sse, 'text/event-stream');

  try {
    const result = await streamChat(baseOpts(endpoint, 'openai'));
    assert.equal(result.nativeToolCalls?.length, 2);
    const byName = Object.fromEntries(result.nativeToolCalls!.map(c => [c.name, c.arguments]));
    assert.deepEqual(byName.t1, {});
    assert.deepEqual(byName.t2, { n: 2 });
  } finally {
    await shutdown();
  }
});
