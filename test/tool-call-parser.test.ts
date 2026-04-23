import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseToolCalls } from '../src/agent/toolCallParser';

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

test('parseToolCalls: single tool_call with JSON body', () => {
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

test('parseToolCalls: fenced JSON body is unwrapped', () => {
  const text = '<tool_call name="listDir">\n```json\n{"path":"src"}\n```\n</tool_call>';
  const r = parseToolCalls(text);
  assert.deepEqual(r.calls[0].args, { path: 'src' });
});

test('parseToolCalls: malformed JSON falls back to raw', () => {
  const text = '<tool_call name="x">{not json}</tool_call>';
  const r = parseToolCalls(text);
  assert.deepEqual(r.calls[0].args, { raw: '{not json}' });
});

test('parseToolCalls: empty body = {}', () => {
  const r = parseToolCalls('<tool_call name="finish"></tool_call>');
  assert.deepEqual(r.calls[0].args, {});
});
