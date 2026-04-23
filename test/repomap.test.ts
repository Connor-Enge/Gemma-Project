// Tests for src/skills/repoMap.ts — Vertical C week 6.
// End-to-end against a real temp workspace + the real Python service.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import { RepoMap, contextForSkill, configureRepoMap } from '../src/skills/repoMap';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const PY_DIR = path.join(REPO_ROOT, 'python');

function pythonAvailable(): string | null {
  const candidates = process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
  for (const cmd of candidates) {
    const r = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
    if (r.status === 0) return cmd;
  }
  return null;
}

const PYTHON = pythonAvailable();

async function mkWorkspace(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gemma-repomap-'));
  const srcDir = path.join(root, 'src');
  await fs.mkdir(srcDir);
  await fs.writeFile(
    path.join(srcDir, 'auth.ts'),
    'import { User } from "./user";\nexport function login(u: User) { return true; }\n',
    'utf8'
  );
  await fs.writeFile(
    path.join(srcDir, 'user.ts'),
    'export interface User { id: string; email: string; }\n',
    'utf8'
  );
  await fs.writeFile(
    path.join(srcDir, 'billing.ts'),
    'export function chargeCard() { /* not relevant */ }\n',
    'utf8'
  );
  return root;
}

test('RepoMap.map: surfaces files by path + body overlap', async t => {
  if (!PYTHON) { t.skip('python unavailable'); return; }
  const ws = await mkWorkspace();
  const rm = new RepoMap({ pythonDir: PY_DIR, pythonPath: PYTHON });
  try {
    const result = await rm.map({
      workspaceRoot: ws,
      query: 'user auth login',
      budgetFiles: 5
    });
    assert.ok(result, 'expected a result');
    const paths = result.files.map(f => f.path);
    assert.ok(paths.some(p => /auth\.ts$/.test(p)), `expected auth.ts in ${paths}`);
    assert.ok(paths.some(p => /user\.ts$/.test(p)), `expected user.ts in ${paths}`);
  } finally {
    rm.dispose();
  }
});

test('RepoMap.map: invalid workspace returns empty', async t => {
  if (!PYTHON) { t.skip('python unavailable'); return; }
  const rm = new RepoMap({ pythonDir: PY_DIR, pythonPath: PYTHON });
  try {
    const result = await rm.map({
      workspaceRoot: '/does/not/exist',
      query: 'anything'
    });
    assert.ok(result);
    assert.equal(result.files.length, 0);
    assert.ok(result.error);
  } finally {
    rm.dispose();
  }
});

test('RepoMap.invalidate: second call re-indexes', async t => {
  if (!PYTHON) { t.skip('python unavailable'); return; }
  const ws = await mkWorkspace();
  const rm = new RepoMap({ pythonDir: PY_DIR, pythonPath: PYTHON });
  try {
    const r1 = await rm.map({ workspaceRoot: ws, query: 'login' });
    assert.ok(r1!.files.length > 0);
    await fs.writeFile(path.join(ws, 'src', 'new.ts'), 'export const login = "hi";\n', 'utf8');
    await rm.invalidate(ws);
    const r2 = await rm.map({ workspaceRoot: ws, query: 'login' });
    assert.ok(r2!.files.some(f => /new\.ts$/.test(f.path)));
  } finally {
    rm.dispose();
  }
});

test('contextForSkill: returns [] when no singleton configured', async () => {
  // Not calling configureRepoMap() — singleton is whatever a previous test
  // left behind. Dispose explicitly to force the null path.
  (await import('../src/skills/repoMap')).disposeRepoMap();
  const out = await contextForSkill({
    workspaceRoot: '/tmp',
    message: 'x',
    skillId: 'y'
  });
  assert.deepEqual(out, []);
});

test('contextForSkill: integrates through the singleton', async t => {
  if (!PYTHON) { t.skip('python unavailable'); return; }
  const ws = await mkWorkspace();
  configureRepoMap({ pythonDir: PY_DIR, pythonPath: PYTHON });
  try {
    const entries = await contextForSkill({
      workspaceRoot: ws,
      message: 'fix the login flow',
      skillId: 'debugger',
      budgetFiles: 3
    });
    assert.ok(entries.length > 0);
  } finally {
    (await import('../src/skills/repoMap')).disposeRepoMap();
  }
});
