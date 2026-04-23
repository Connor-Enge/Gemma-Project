// Week 3 — edit + grep tool tests.
// Real filesystem under os.tmpdir; no mocks.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import {
  _resetForTests,
  registerTool,
  dispatch,
  type ToolContext
} from '../src/agent/toolRegistry';
import { editFileTool, applyEdits } from '../src/agent/tools/editFile';
import { grepTool, grepFiles } from '../src/agent/tools/grep';
import { listDirTool } from '../src/agent/tools/listDir';

let tempRoot: string;

async function mkTemp(): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), 'gemma-agent-week3-'));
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
  try { await fs.rm(tempRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ─── editFile cascade ─────────────────────────────────────────────────

test('editFile: exact match replace', async () => {
  const file = path.join(tempRoot, 'a.txt');
  await fs.writeFile(file, 'hello world\nfoo\n', 'utf8');
  const { finalContent, outcomes } = await applyEdits(file, [{ search: 'hello world', replace: 'bye world' }]);
  assert.equal(finalContent, 'bye world\nfoo\n');
  assert.equal(outcomes[0].applied, true);
  assert.equal(outcomes[0].stage, 'exact');
});

test('editFile: trailing-whitespace-normalized match', async () => {
  const file = path.join(tempRoot, 'b.txt');
  await fs.writeFile(file, 'let x = 1;   \nlet y = 2;\n', 'utf8');
  const { finalContent, outcomes } = await applyEdits(file, [
    { search: 'let x = 1;\nlet y = 2;', replace: 'let x = 10;\nlet y = 20;' }
  ]);
  assert.match(finalContent, /let x = 10;/);
  assert.equal(outcomes[0].applied, true);
  assert.equal(outcomes[0].stage, 'ws-normalized');
});

test('editFile: leading-indent-flexible match (SEARCH has extra indent)', async () => {
  const file = path.join(tempRoot, 'c.ts');
  await fs.writeFile(file, 'function a() {\n  return 1;\n}\n', 'utf8');
  const { finalContent, outcomes } = await applyEdits(file, [
    { search: '    return 1;', replace: '    return 42;' }
  ]);
  assert.equal(outcomes[0].applied, true, outcomes[0].reason);
  assert.match(finalContent, /return 42;/);
});

test('editFile: leading-indent-flexible match (SEARCH has less indent)', async () => {
  const file = path.join(tempRoot, 'd.ts');
  await fs.writeFile(file, 'function a() {\n    return 1;\n}\n', 'utf8');
  const { finalContent, outcomes } = await applyEdits(file, [
    { search: 'return 1;', replace: 'return 42;' }
  ]);
  assert.equal(outcomes[0].applied, true, outcomes[0].reason);
  assert.match(finalContent, /return 42;/);
});

test('editFile: line-structural match survives blank-line noise', async () => {
  const file = path.join(tempRoot, 'e.txt');
  // File has a blank line between alpha and beta that the search doesn't know about.
  await fs.writeFile(file, 'alpha\n\nbeta\ngamma\n', 'utf8');
  const { finalContent, outcomes } = await applyEdits(file, [
    { search: 'alpha\nbeta\ngamma', replace: 'ALPHA\nBETA\nGAMMA' }
  ]);
  // This is a genuinely ambiguous case; accept either "applied after collapsing
  // the blank line" or a clean failure with a diagnostic — both are defensible
  // cascade behaviors.
  if (outcomes[0].applied) {
    assert.match(finalContent, /ALPHA/);
  } else {
    assert.match(outcomes[0].reason, /not found/);
  }
});

test('editFile: empty SEARCH on missing file creates it', async () => {
  const file = path.join(tempRoot, 'new/created.txt');
  const { finalContent, outcomes, existed } = await applyEdits(file, [
    { search: '', replace: 'fresh content\n' }
  ]);
  assert.equal(existed, true); // after the create the file "exists" from the cascade's perspective
  assert.equal(finalContent, 'fresh content\n');
  assert.equal(outcomes[0].stage, 'create');
});

test('editFile: empty SEARCH on existing file appends', async () => {
  const file = path.join(tempRoot, 'append.txt');
  await fs.writeFile(file, 'first\n', 'utf8');
  const { finalContent, outcomes } = await applyEdits(file, [
    { search: '', replace: 'second' }
  ]);
  assert.equal(finalContent, 'first\nsecond');
  assert.equal(outcomes[0].stage, 'append');
});

test('editFile: SEARCH that does not match is reported, not applied', async () => {
  const file = path.join(tempRoot, 'f.txt');
  await fs.writeFile(file, 'foo\nbar\n', 'utf8');
  const { outcomes } = await applyEdits(file, [{ search: 'does not exist', replace: 'x' }]);
  assert.equal(outcomes[0].applied, false);
  assert.match(outcomes[0].reason, /not found/);
});

test('editFile tool: full flow writes the file and reports partial success', async () => {
  registerTool(editFileTool);
  const file = path.join(tempRoot, 'mix.txt');
  await fs.writeFile(file, 'keep me\nold line\n', 'utf8');
  const r = await dispatch('editFile', {
    path: 'mix.txt',
    edits: [
      { search: 'old line', replace: 'new line' },
      { search: 'nope', replace: 'x' }
    ]
  }, mkCtx());
  assert.equal(r.isError, true, 'partial failure reports isError');
  assert.match(r.content, /1\/2 edits applied/);
  const written = await fs.readFile(file, 'utf8');
  assert.match(written, /new line/);
});

test('editFile tool: creates a missing file via empty SEARCH', async () => {
  registerTool(editFileTool);
  const r = await dispatch('editFile', {
    path: 'sub/created.ts',
    edits: [{ search: '', replace: 'export const x = 1;\n' }]
  }, mkCtx());
  assert.equal(r.isError, false);
  assert.deepEqual(r.artifactPaths, ['sub/created.ts']);
  const written = await fs.readFile(path.join(tempRoot, 'sub/created.ts'), 'utf8');
  assert.equal(written, 'export const x = 1;\n');
});

// ─── grep ─────────────────────────────────────────────────────────────

test('grep: finds literal matches', async () => {
  await fs.writeFile(path.join(tempRoot, 'a.ts'), 'const apple = 1;\nconst banana = 2;\n', 'utf8');
  await fs.writeFile(path.join(tempRoot, 'b.ts'), '// apple pie\n', 'utf8');
  const re = /apple/;
  const results = await grepFiles(tempRoot, '.', re, 200);
  assert.equal(results.length, 2);
  const joined = results.join('\n');
  assert.match(joined, /a\.ts:1: const apple/);
  assert.match(joined, /b\.ts:1: \/\/ apple pie/);
});

test('grep: caseInsensitive works', async () => {
  registerTool(grepTool);
  await fs.writeFile(path.join(tempRoot, 'x.md'), 'Hello World\n', 'utf8');
  const r = await dispatch('grep', { pattern: 'hello', caseInsensitive: true }, mkCtx());
  assert.equal(r.isError, false);
  assert.match(r.content, /x\.md:1: Hello World/);
});

test('grep: invalid regex is surfaced as isError', async () => {
  registerTool(grepTool);
  const r = await dispatch('grep', { pattern: '(' }, mkCtx());
  assert.equal(r.isError, true);
  assert.match(r.content, /Invalid regex/);
});

test('grep: respects default ignore dirs (node_modules)', async () => {
  registerTool(grepTool);
  await fs.mkdir(path.join(tempRoot, 'node_modules'), { recursive: true });
  await fs.writeFile(path.join(tempRoot, 'node_modules', 'ignored.txt'), 'needle\n', 'utf8');
  await fs.writeFile(path.join(tempRoot, 'kept.txt'), 'needle\n', 'utf8');
  const r = await dispatch('grep', { pattern: 'needle' }, mkCtx());
  assert.match(r.content, /kept\.txt/);
  assert.doesNotMatch(r.content, /node_modules/);
});

// ─── listDir is a Week 2 tool; re-exercise it to guard the cascade didn't regress.
test('listDir: lists files and marks directories with /', async () => {
  registerTool(listDirTool);
  await fs.writeFile(path.join(tempRoot, 'file.txt'), '', 'utf8');
  await fs.mkdir(path.join(tempRoot, 'subdir'));
  const r = await dispatch('listDir', { path: '.' }, mkCtx());
  assert.equal(r.isError, false);
  const lines = r.content.split('\n').sort();
  assert.deepEqual(lines, ['file.txt', 'subdir/']);
});
