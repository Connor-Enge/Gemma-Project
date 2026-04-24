import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseToolCalls } from '../src/agent/toolCallParser';

const REGISTERED = new Set(['readFile', 'writeFile', 'editFile', 'listDir', 'bash', 'grep', 'finish']);
const opts = { isRegistered: (n: string) => REGISTERED.has(n) };

test('parseToolCalls: empty input has no calls', () => {
  const r = parseToolCalls('');
  assert.deepEqual(r.calls, []);
  assert.equal(r.plainText, '');
});

test('parseToolCalls: no tags = all plain text', () => {
  const r = parseToolCalls('hello world');
  assert.deepEqual(r.calls, []);
  assert.equal(r.plainText, 'hello world');
});

test('parseToolCalls: single tool_call with JSON body (legacy id signature)', () => {
  const text = 'I will read the file.\n<tool_call name="readFile">{"path":"a.txt"}</tool_call>\nDone.';
  const r = parseToolCalls(text, 'c1');
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].name, 'readFile');
  assert.equal(r.calls[0].id, 'c1-1');
  assert.deepEqual(r.calls[0].args, { path: 'a.txt' });
  assert.equal(r.plainText.trim(), 'I will read the file.\n\nDone.');
});

test('parseToolCalls: multiple calls in order', () => {
  const text = '<tool_call name="a">{}</tool_call><tool_call name="b">{"x":1}</tool_call>';
  const r = parseToolCalls(text);
  assert.equal(r.calls.length, 2);
  assert.equal(r.calls[0].name, 'a');
  assert.equal(r.calls[1].name, 'b');
  assert.deepEqual(r.calls[1].args, { x: 1 });
});

test('parseToolCalls: fenced JSON body inside tag is unwrapped', () => {
  const text = '<tool_call name="listDir">\n```json\n{"path":"src"}\n```\n</tool_call>';
  const r = parseToolCalls(text, opts);
  assert.deepEqual(r.calls[0].args, { path: 'src' });
});

test('parseToolCalls: malformed JSON falls back to {raw: ...}', () => {
  const text = '<tool_call name="x">{not json}</tool_call>';
  const r = parseToolCalls(text);
  assert.deepEqual(r.calls[0].args, { raw: '{not json}' });
});

test('parseToolCalls: empty body = {}', () => {
  const r = parseToolCalls('<tool_call name="finish"></tool_call>');
  assert.deepEqual(r.calls[0].args, {});
});

// ─── new: envelope-shape robustness ────────────────────────────────────

test('parseToolCalls: single-quoted attribute', () => {
  const text = "<tool_call name='writeFile'>{\"path\":\"a.txt\",\"content\":\"x\"}</tool_call>";
  const r = parseToolCalls(text, opts);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].name, 'writeFile');
  assert.deepEqual(r.calls[0].args, { path: 'a.txt', content: 'x' });
});

test('parseToolCalls: unquoted attribute', () => {
  const text = '<tool_call name=writeFile>{"path":"a.txt","content":"x"}</tool_call>';
  const r = parseToolCalls(text, opts);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].name, 'writeFile');
});

test('parseToolCalls: snake_case tool name resolved via alias', () => {
  const text = '<tool_call name="write_file">{"file_path":"a.txt","content":"x"}</tool_call>';
  const r = parseToolCalls(text, opts);
  assert.equal(r.calls[0].name, 'writeFile');
  assert.deepEqual(r.calls[0].args, { path: 'a.txt', content: 'x' });
});

test('parseToolCalls: attribute-style args + body content', () => {
  const text = '<tool_call name="writeFile" path="a.txt">hello</tool_call>';
  const r = parseToolCalls(text, opts);
  assert.equal(r.calls[0].name, 'writeFile');
  // Attribute path comes through; body becomes content (because unparseable as JSON).
  assert.deepEqual(r.calls[0].args, { path: 'a.txt', content: 'hello' });
});

test('parseToolCalls: ```tool_call fenced shape', () => {
  const text = '```tool_call\n{"name":"writeFile","arguments":{"path":"a.txt","content":"x"}}\n```';
  const r = parseToolCalls(text, opts);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].name, 'writeFile');
  assert.deepEqual(r.calls[0].args, { path: 'a.txt', content: 'x' });
});

test('parseToolCalls: ```json fenced native shape', () => {
  const text = '```json\n{"name":"finish","arguments":{"summary":"done"}}\n```';
  const r = parseToolCalls(text, opts);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].name, 'finish');
  assert.deepEqual(r.calls[0].args, { summary: 'done' });
});

test('parseToolCalls: bare native object on its own', () => {
  const text = '{"name":"writeFile","arguments":{"path":"a.txt","content":"x"}}';
  const r = parseToolCalls(text, opts);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].name, 'writeFile');
});

test('parseToolCalls: bare native object with prose around it', () => {
  const text = 'Sure!\n{"name":"finish","arguments":{"summary":"ok"}}\nThanks';
  const r = parseToolCalls(text, opts);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].name, 'finish');
});

test('parseToolCalls: Anthropic-style function_calls/invoke envelope', () => {
  const text = [
    '<function_calls>',
    '<invoke name="writeFile">',
    '<parameter name="path">a.txt</parameter>',
    '<parameter name="content">hello world</parameter>',
    '</invoke>',
    '</function_calls>'
  ].join('\n');
  const r = parseToolCalls(text, opts);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].name, 'writeFile');
  assert.deepEqual(r.calls[0].args, { path: 'a.txt', content: 'hello world' });
});

test('parseToolCalls: trailing comma in body is repaired', () => {
  const text = '<tool_call name="writeFile">{"path":"a.txt","content":"x",}</tool_call>';
  const r = parseToolCalls(text, opts);
  assert.deepEqual(r.calls[0].args, { path: 'a.txt', content: 'x' });
});

test('parseToolCalls: backticks in JS template literal survive (Gemma transcript regression)', () => {
  // The exact scenario from the Connor transcript: template literals carrying
  // single quotes (apostrophe in "Player 1's"). Backticks are valid raw chars
  // in JSON, but our previous parser would silently drop the call if anything
  // in the JSON failed to parse. Verify the call lands intact end-to-end.
  const content = "updateStatus(`Player 1's Turn`);";
  const json = JSON.stringify({ path: 'script.js', content });
  const text = `<tool_call name="writeFile">${json}</tool_call>`;
  const r = parseToolCalls(text, opts);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].name, 'writeFile');
  const args = r.calls[0].args as { path: string; content: string };
  assert.equal(args.path, 'script.js');
  assert.equal(args.content, content);
  // Make sure plainText doesn't contain the leaked XML.
  assert.equal(r.plainText.includes('<tool_call'), false);
});

test('parseToolCalls: prose surrounding multiple calls preserved', () => {
  const text = 'Plan:\n<tool_call name="readFile">{"path":"a"}</tool_call>\nNext:\n<tool_call name="readFile">{"path":"b"}</tool_call>\nDone.';
  const r = parseToolCalls(text, opts);
  assert.equal(r.calls.length, 2);
  assert.match(r.plainText, /Plan:/);
  assert.match(r.plainText, /Next:/);
  assert.match(r.plainText, /Done\./);
  assert.equal(r.plainText.includes('<tool_call'), false);
});

test('parseToolCalls: snake_case argument keys repaired in fenced shape', () => {
  const text = '```tool_call\n{"name":"write_file","arguments":{"file_path":"a.txt","text":"hi"}}\n```';
  const r = parseToolCalls(text, opts);
  assert.equal(r.calls[0].name, 'writeFile');
  assert.deepEqual(r.calls[0].args, { path: 'a.txt', content: 'hi' });
});

test('parseToolCalls: nested {arguments: {arguments: {...}}} unwrapped', () => {
  const text = '<tool_call name="finish">{"arguments":{"arguments":{"summary":"hi"}}}</tool_call>';
  const r = parseToolCalls(text, opts);
  assert.deepEqual(r.calls[0].args, { summary: 'hi' });
});

test('parseToolCalls: truncated tool_call (no close tag) still extracts a body', () => {
  const text = '<tool_call name="writeFile">{"path":"a.txt","content":"hi"}';
  const r = parseToolCalls(text, opts);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].name, 'writeFile');
  assert.deepEqual(r.calls[0].args, { path: 'a.txt', content: 'hi' });
});
