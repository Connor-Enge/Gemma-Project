// Contract §2 — Tool Registry.
// See contracts.md §2. Shape lock-in + runtime signature assertions. The stubs in
// src/agent/toolRegistry.ts throw today; this test will pass once Vertical A lands real
// register/unregister behavior.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  registerTool,
  unregisterTool,
  TOOL_RESULT_MAX_CHARS,
  type ToolDefinition,
  type ToolContext,
  type ToolResult
} from '../src/agent/toolRegistry';

test('TOOL_RESULT_MAX_CHARS is 8000', () => {
  assert.equal(TOOL_RESULT_MAX_CHARS, 8_000);
});

test('ToolDefinition has the contracted shape', () => {
  const tool: ToolDefinition = {
    name: 'readFile',
    description: 'Read a file',
    schema: { type: 'object' },
    handler: async (_args, _ctx) => ({ content: '', isError: false }),
    provider: 'core',
    requiresApproval: false
  };
  assert.equal(tool.name, 'readFile');
  assert.equal(tool.provider, 'core');
  assert.equal(tool.requiresApproval, false);
});

test('ToolContext has the contracted fields', () => {
  const ctx: ToolContext = {
    sessionId: 's1',
    workspaceRoot: '/tmp',
    signal: new AbortController().signal,
    emitEvent: _e => undefined
  };
  assert.equal(ctx.sessionId, 's1');
});

test('ToolResult trims are enforced by the agent, but shape is preserved', () => {
  const r: ToolResult = { content: 'ok', isError: false, artifactPaths: ['x.txt'] };
  assert.equal(r.artifactPaths?.[0], 'x.txt');
});

test('registerTool round-trip', () => {
  const tool: ToolDefinition = {
    name: 'noop',
    description: '',
    schema: {},
    handler: async () => ({ content: '', isError: false }),
    provider: 'core',
    requiresApproval: false
  };
  // Week 0: stub throws. Vertical A wk1: both calls succeed.
  registerTool(tool);
  unregisterTool('noop');
});
