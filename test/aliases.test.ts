import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveToolName, coerceArgs } from '../src/agent/aliases';

const REGISTERED = new Set(['writeFile', 'readFile', 'editFile', 'listDir', 'bash', 'grep', 'finish', 'activateSkill']);
const isReg = (n: string) => REGISTERED.has(n);

// ─── resolveToolName ───────────────────────────────────────────────────

test('resolveToolName: exact registered passes through', () => {
  assert.equal(resolveToolName('writeFile', isReg), 'writeFile');
});

test('resolveToolName: snake_case → camelCase', () => {
  assert.equal(resolveToolName('write_file', isReg), 'writeFile');
  assert.equal(resolveToolName('read_file', isReg), 'readFile');
  assert.equal(resolveToolName('edit_file', isReg), 'editFile');
  assert.equal(resolveToolName('list_dir', isReg), 'listDir');
});

test('resolveToolName: case-insensitive', () => {
  assert.equal(resolveToolName('WRITE_FILE', isReg), 'writeFile');
  assert.equal(resolveToolName('WriteFile', isReg), 'writeFile'); // PascalCase via lowercase fallback
});

test('resolveToolName: common synonyms', () => {
  assert.equal(resolveToolName('shell', isReg), 'bash');
  assert.equal(resolveToolName('exec', isReg), 'bash');
  assert.equal(resolveToolName('search', isReg), 'grep');
  assert.equal(resolveToolName('done', isReg), 'finish');
  assert.equal(resolveToolName('save_file', isReg), 'writeFile');
});

test('resolveToolName: unknown name passes through', () => {
  assert.equal(resolveToolName('totally_made_up_tool', isReg), 'totally_made_up_tool');
});

// ─── coerceArgs: writeFile ─────────────────────────────────────────────

test('coerceArgs writeFile: file_path → path, text → content', () => {
  assert.deepEqual(
    coerceArgs('writeFile', { file_path: 'a.txt', text: 'hi' }),
    { path: 'a.txt', content: 'hi' }
  );
});

test('coerceArgs writeFile: filename + body', () => {
  assert.deepEqual(
    coerceArgs('writeFile', { filename: 'x.js', body: 'console.log(1);' }),
    { path: 'x.js', content: 'console.log(1);' }
  );
});

test('coerceArgs writeFile: canonical preferred when both forms present', () => {
  assert.deepEqual(
    coerceArgs('writeFile', { path: 'a.txt', file_path: 'b.txt', content: 'x' }),
    { path: 'a.txt', content: 'x' }
  );
});

test('coerceArgs writeFile: contents (plural) → content', () => {
  assert.deepEqual(
    coerceArgs('writeFile', { path: 'a.txt', contents: 'x' }),
    { path: 'a.txt', content: 'x' }
  );
});

// ─── coerceArgs: bash / grep / listDir ─────────────────────────────────

test('coerceArgs bash: cmd → command', () => {
  assert.deepEqual(coerceArgs('bash', { cmd: 'ls' }), { command: 'ls' });
});

test('coerceArgs grep: query → pattern, ignore_case → caseInsensitive', () => {
  assert.deepEqual(
    coerceArgs('grep', { query: 'foo', ignore_case: true, max_results: 50 }),
    { pattern: 'foo', caseInsensitive: true, maxResults: 50 }
  );
});

test('coerceArgs listDir: dir → path, folder → path', () => {
  assert.deepEqual(coerceArgs('listDir', { dir: 'src' }), { path: 'src' });
  assert.deepEqual(coerceArgs('listDir', { folder: 'src' }), { path: 'src' });
});

// ─── coerceArgs: editFile ──────────────────────────────────────────────

test('coerceArgs editFile: singular edit → edits[]', () => {
  assert.deepEqual(
    coerceArgs('editFile', { path: 'a.ts', edit: { search: 'a', replace: 'b' } }),
    { path: 'a.ts', edits: [{ search: 'a', replace: 'b' }] }
  );
});

test('coerceArgs editFile: find/replacement → search/replace', () => {
  assert.deepEqual(
    coerceArgs('editFile', { path: 'a.ts', edits: [{ find: 'a', replacement: 'b' }] }),
    { path: 'a.ts', edits: [{ search: 'a', replace: 'b' }] }
  );
});

test('coerceArgs editFile: old_text/new_text → search/replace', () => {
  assert.deepEqual(
    coerceArgs('editFile', { path: 'a.ts', edits: [{ old_text: 'a', new_text: 'b' }] }),
    { path: 'a.ts', edits: [{ search: 'a', replace: 'b' }] }
  );
});

// ─── nested envelope unwrap ────────────────────────────────────────────

test('coerceArgs: unwraps {arguments: {...}}', () => {
  assert.deepEqual(
    coerceArgs('writeFile', { arguments: { path: 'x', content: 'y' } }),
    { path: 'x', content: 'y' }
  );
});

test('coerceArgs: unwraps {parameters: {...}}', () => {
  assert.deepEqual(
    coerceArgs('writeFile', { parameters: { path: 'x', content: 'y' } }),
    { path: 'x', content: 'y' }
  );
});

test('coerceArgs: unwraps deeply nested {args: {arguments: {...}}}', () => {
  assert.deepEqual(
    coerceArgs('writeFile', { args: { arguments: { path: 'x', content: 'y' } } }),
    { path: 'x', content: 'y' }
  );
});

test('coerceArgs: leaves multi-key envelope alone', () => {
  // Two keys = not an envelope — pass through.
  const args = { arguments: { a: 1 }, extra: 2 };
  const out = coerceArgs('writeFile', args) as Record<string, unknown>;
  assert.equal((out.arguments as { a: number }).a, 1);
  assert.equal(out.extra, 2);
});
