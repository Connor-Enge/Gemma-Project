// Unit tests for src/agent/toolRegistry.ts — Vertical A, Week 1.
// Covers: register/unregister/get/list/dispatch/duplicate/error/trim/abort.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  registerTool,
  unregisterTool,
  getTool,
  listTools,
  dispatch,
  TOOL_RESULT_MAX_CHARS,
  _resetForTests,
  type ToolDefinition,
  type ToolContext
} from '../src/agent/toolRegistry';

function mkCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    sessionId: 's1',
    workspaceRoot: process.cwd(),
    signal: new AbortController().signal,
    emitEvent: () => undefined,
    ...overrides
  };
}

function mkTool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    name: 'noop',
    description: 'no-op',
    schema: {},
    provider: 'core',
    requiresApproval: false,
    handler: async () => ({ content: 'ok', isError: false }),
    ...overrides
  };
}

beforeEach(() => _resetForTests());

test('registerTool + getTool: round trip', () => {
  const t = mkTool({ name: 'readFile' });
  registerTool(t);
  assert.equal(getTool('readFile'), t);
});

test('registerTool: rejects empty name', () => {
  assert.throws(() => registerTool(mkTool({ name: '' })), /name is required/);
});

test('registerTool: rejects duplicates', () => {
  registerTool(mkTool({ name: 'dup' }));
  assert.throws(() => registerTool(mkTool({ name: 'dup' })), /already registered/);
});

test('unregisterTool: removes the tool', () => {
  registerTool(mkTool({ name: 'x' }));
  unregisterTool('x');
  assert.equal(getTool('x'), undefined);
});

test('unregisterTool: silent on unknown names', () => {
  assert.doesNotThrow(() => unregisterTool('never-registered'));
});

test('listTools: returns all registered', () => {
  registerTool(mkTool({ name: 'a' }));
  registerTool(mkTool({ name: 'b' }));
  const names = listTools().map(t => t.name).sort();
  assert.deepEqual(names, ['a', 'b']);
});

test('dispatch: returns handler result', async () => {
  registerTool(mkTool({
    name: 'echo',
    handler: async (args) => ({ content: `saw ${JSON.stringify(args)}`, isError: false })
  }));
  const r = await dispatch('echo', { a: 1 }, mkCtx());
  assert.equal(r.isError, false);
  assert.equal(r.content, 'saw {"a":1}');
});

test('dispatch: unknown tool returns isError', async () => {
  const r = await dispatch('missing', {}, mkCtx());
  assert.equal(r.isError, true);
  assert.match(r.content, /Unknown tool/);
});

test('dispatch: handler throws are caught and wrapped', async () => {
  registerTool(mkTool({
    name: 'boom',
    handler: async () => { throw new Error('kaboom'); }
  }));
  const r = await dispatch('boom', {}, mkCtx());
  assert.equal(r.isError, true);
  assert.match(r.content, /threw.*kaboom/);
});

test('dispatch: respects pre-aborted signal', async () => {
  registerTool(mkTool({ name: 'never' }));
  const ac = new AbortController();
  ac.abort();
  const r = await dispatch('never', {}, mkCtx({ signal: ac.signal }));
  assert.equal(r.isError, true);
  assert.match(r.content, /Aborted before/);
});

test('dispatch: trims content beyond TOOL_RESULT_MAX_CHARS', async () => {
  const big = 'x'.repeat(TOOL_RESULT_MAX_CHARS + 500);
  registerTool(mkTool({
    name: 'huge',
    handler: async () => ({ content: big, isError: false })
  }));
  const r = await dispatch('huge', {}, mkCtx());
  assert.ok(r.content.startsWith('x'.repeat(1000)), 'keeps the head');
  assert.match(r.content, /truncated — 500 chars dropped/);
  assert.ok(r.content.length > TOOL_RESULT_MAX_CHARS, 'truncation note is appended');
});
