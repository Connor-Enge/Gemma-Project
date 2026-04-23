// Unit tests for the four core tools — Vertical A, Week 1.
// Tools run against a real temp dir; no mocks.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import {
  _resetForTests,
  registerTool,
  dispatch,
  type ToolContext,
  type ToolDefinition
} from '../src/agent/toolRegistry';
import { readFileTool } from '../src/agent/tools/readFile';
import { writeFileTool } from '../src/agent/tools/writeFile';
import { bashTool } from '../src/agent/tools/bash';
import { finishTool } from '../src/agent/tools/finish';
import { CORE_TOOLS, registerCoreTools } from '../src/agent/tools';
import { resolveWithinWorkspace, PathOutsideWorkspaceError } from '../src/agent/tools/paths';

let tempRoot: string;

async function mkTemp(): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), 'gemma-agent-test-'));
}

function mkCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    sessionId: 's1',
    workspaceRoot: tempRoot,
    signal: new AbortController().signal,
    emitEvent: () => undefined,
    ...overrides
  };
}

beforeEach(async () => {
  _resetForTests();
  tempRoot = await mkTemp();
});

after(async () => {
  // Best-effort cleanup of anything left behind by a failing test.
  try { await fs.rm(tempRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ─── paths ────────────────────────────────────────────────────────────

test('resolveWithinWorkspace: allows relative paths inside root', () => {
  const r = resolveWithinWorkspace(tempRoot, 'sub/file.txt');
  assert.equal(r, path.resolve(tempRoot, 'sub/file.txt'));
});

test('resolveWithinWorkspace: rejects ../ escapes', () => {
  assert.throws(
    () => resolveWithinWorkspace('/tmp/ws', '../escape.txt'),
    (e: Error) => e instanceof PathOutsideWorkspaceError
  );
});

test('resolveWithinWorkspace: rejects absolute paths outside root', () => {
  assert.throws(
    () => resolveWithinWorkspace('/tmp/ws', '/etc/passwd'),
    PathOutsideWorkspaceError
  );
});

// ─── registerCoreTools ────────────────────────────────────────────────

test('registerCoreTools: registers core tools with expected names', () => {
  registerCoreTools();
  const names = CORE_TOOLS.map(t => t.name).sort();
  assert.deepEqual(names, ['activateSkill', 'bash', 'editFile', 'finish', 'grep', 'listDir', 'readFile', 'writeFile']);
});

test('core tool approval flags match the plan', () => {
  const flags = Object.fromEntries(
    (CORE_TOOLS as readonly ToolDefinition[]).map(t => [t.name, t.requiresApproval])
  );
  assert.deepEqual(flags, {
    readFile: false,
    writeFile: true,
    bash: true,
    finish: false,
    listDir: false,
    editFile: true,
    grep: false,
    activateSkill: false
  });
});

// ─── readFile ─────────────────────────────────────────────────────────

test('readFile: reads an existing file', async () => {
  await fs.writeFile(path.join(tempRoot, 'hello.txt'), 'hi there', 'utf8');
  registerTool(readFileTool);
  const r = await dispatch('readFile', { path: 'hello.txt' }, mkCtx());
  assert.equal(r.isError, false);
  assert.equal(r.content, 'hi there');
});

test('readFile: missing path arg surfaces as isError', async () => {
  registerTool(readFileTool);
  const r = await dispatch('readFile', {}, mkCtx());
  assert.equal(r.isError, true);
  assert.match(r.content, /path.*required/);
});

test('readFile: path outside workspace is rejected', async () => {
  registerTool(readFileTool);
  const r = await dispatch('readFile', { path: '../outside.txt' }, mkCtx());
  assert.equal(r.isError, true);
  assert.match(r.content, /outside workspace root/);
});

// ─── writeFile ────────────────────────────────────────────────────────

test('writeFile: writes and reports byte count', async () => {
  registerTool(writeFileTool);
  const r = await dispatch(
    'writeFile',
    { path: 'out/hello.txt', content: 'payload' },
    mkCtx()
  );
  assert.equal(r.isError, false);
  assert.match(r.content, /Wrote 7 bytes/);
  assert.deepEqual(r.artifactPaths, ['out/hello.txt']);
  const written = await fs.readFile(path.join(tempRoot, 'out/hello.txt'), 'utf8');
  assert.equal(written, 'payload');
});

test('writeFile: rejects missing content arg', async () => {
  registerTool(writeFileTool);
  const r = await dispatch('writeFile', { path: 'x.txt' }, mkCtx());
  assert.equal(r.isError, true);
  assert.match(r.content, /content.*required/);
});

// ─── bash ─────────────────────────────────────────────────────────────

test('bash: captures stdout from a trivial command', async () => {
  registerTool(bashTool);
  const cmd = process.platform === 'win32' ? 'echo hello' : "printf 'hello'";
  const r = await dispatch('bash', { command: cmd }, mkCtx());
  assert.equal(r.isError, false, `unexpected error: ${r.content}`);
  assert.match(r.content, /hello/);
  assert.match(r.content, /exit: code=0/);
});

test('bash: non-zero exit is surfaced as isError', async () => {
  registerTool(bashTool);
  const cmd = process.platform === 'win32' ? 'exit 3' : 'exit 3';
  const r = await dispatch('bash', { command: cmd }, mkCtx());
  assert.equal(r.isError, true);
  assert.match(r.content, /exit: code=3/);
});

test('bash: timeout kills the process', async () => {
  registerTool(bashTool);
  // Sleep > timeoutMs so the watchdog fires. 500ms is enough.
  const cmd = process.platform === 'win32'
    ? 'ping -n 3 127.0.0.1 > NUL'
    : 'sleep 1';
  const r = await dispatch('bash', { command: cmd, timeoutMs: 100 }, mkCtx());
  assert.equal(r.isError, true);
  assert.match(r.content, /timed out/);
});

// ─── finish ──────────────────────────────────────────────────────────

test('finish: emits phaseEnd and returns summary', async () => {
  registerTool(finishTool);
  const events: unknown[] = [];
  const ctx = mkCtx({ emitEvent: e => events.push(e) });
  const r = await dispatch('finish', { summary: 'done!' }, ctx);
  assert.equal(r.isError, false);
  assert.match(r.content, /Finished: done!/);
  assert.deepEqual(events, [{ type: 'phaseEnd', name: 'turn', failed: false }]);
});

test('finish: works without a summary arg', async () => {
  registerTool(finishTool);
  const r = await dispatch('finish', undefined, mkCtx());
  assert.equal(r.isError, false);
  assert.equal(r.content, 'Finished.');
});
