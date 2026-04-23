// Tests for src/skills/loader.ts — Vertical C week 2.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import {
  loadSkills,
  indexByDomain,
  domainOf,
  defaultRoots,
  type LoaderRoots
} from '../src/skills/loader';

async function mkTmp(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'gemma-loader-'));
}

async function writeSkill(
  root: string,
  domain: string | null,
  name: string,
  frontmatter: Record<string, string>,
  body = 'body'
): Promise<string> {
  const dir = domain ? path.join(root, domain, name) : path.join(root, name);
  await fs.mkdir(dir, { recursive: true });
  const lines = ['---'];
  for (const [k, v] of Object.entries(frontmatter)) lines.push(`${k}: ${v}`);
  lines.push('---');
  lines.push(body);
  await fs.writeFile(path.join(dir, 'SKILL.md'), lines.join('\n'), 'utf8');
  return dir;
}

const MIN_FM = {
  name: '',
  description: 'd',
  'allowed-tools': '[finish]',
  'trigger-phrases': '[x]',
  source: 'custom'
};

test('loadSkills: shipped dir with one domain', async () => {
  const tmp = await mkTmp();
  const shipped = path.join(tmp, 'skills');
  await writeSkill(shipped, 'engineering', 'planner', { ...MIN_FM, name: 'planner' });
  await writeSkill(shipped, 'engineering', 'debugger', { ...MIN_FM, name: 'debugger' });

  const result = await loadSkills({ shipped });
  assert.deepEqual(result.errors, []);
  assert.equal(result.skills.length, 2);
  const ids = result.skills.map(s => s.id).sort();
  assert.deepEqual(ids, ['debugger', 'planner']);
});

test('loadSkills: missing roots are silent', async () => {
  const tmp = await mkTmp();
  const result = await loadSkills({
    shipped: path.join(tmp, 'skills'),
    vendored: path.join(tmp, 'vendored'),
    user: path.join(tmp, 'user'),
    project: path.join(tmp, 'project')
  });
  assert.deepEqual(result, { skills: [], errors: [] });
});

test('loadSkills: malformed frontmatter becomes a LoadError, not a throw', async () => {
  const tmp = await mkTmp();
  const shipped = path.join(tmp, 'skills');
  await fs.mkdir(path.join(shipped, 'bogus', 'broken'), { recursive: true });
  await fs.writeFile(
    path.join(shipped, 'bogus', 'broken', 'SKILL.md'),
    '--- no ending delimiter\nbody',
    'utf8'
  );

  const result = await loadSkills({ shipped });
  assert.equal(result.skills.length, 0);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].message, /frontmatter/);
});

test('loadSkills: project origin shadows shipped for same skill id', async () => {
  const tmp = await mkTmp();
  const shipped = path.join(tmp, 'skills');
  const project = path.join(tmp, 'project');
  await writeSkill(shipped, 'engineering', 'planner', { ...MIN_FM, name: 'planner' });
  await writeSkill(project, null, 'planner', { ...MIN_FM, name: 'planner' });

  const result = await loadSkills({ shipped, project });
  assert.equal(result.skills.length, 1);
  assert.equal(result.skills[0].origin, 'project');
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].message, /shadowed|duplicate/);
});

test('loadSkills: missing grammar file = load error', async () => {
  const tmp = await mkTmp();
  const shipped = path.join(tmp, 'skills');
  await writeSkill(shipped, 'engineering', 'planner', {
    ...MIN_FM,
    name: 'planner',
    grammar: 'grammar.gbnf'
  });
  const result = await loadSkills({ shipped });
  assert.equal(result.skills.length, 0);
  assert.match(result.errors[0].message, /grammar file missing/);
});

test('loadSkills: grammar present is loaded cleanly', async () => {
  const tmp = await mkTmp();
  const shipped = path.join(tmp, 'skills');
  const dir = await writeSkill(shipped, 'engineering', 'planner', {
    ...MIN_FM,
    name: 'planner',
    grammar: 'grammar.gbnf'
  });
  await fs.writeFile(path.join(dir, 'grammar.gbnf'), 'root ::= "x"\n', 'utf8');
  const result = await loadSkills({ shipped });
  assert.deepEqual(result.errors, []);
  assert.equal(result.skills[0].grammarPath, path.join(dir, 'grammar.gbnf'));
});

test('domainOf: returns the enclosing domain dir', async () => {
  const tmp = await mkTmp();
  const shipped = path.join(tmp, 'skills');
  await writeSkill(shipped, 'engineering', 'planner', { ...MIN_FM, name: 'planner' });
  const result = await loadSkills({ shipped });
  assert.equal(domainOf(result.skills[0]), 'engineering');
});

test('domainOf: null when skill sits at the root', async () => {
  const tmp = await mkTmp();
  const project = path.join(tmp, '.agent', 'skills');
  await writeSkill(project, null, 'adhoc', { ...MIN_FM, name: 'adhoc' });
  const result = await loadSkills({ shipped: path.join(tmp, 'shipped'), project });
  assert.equal(domainOf(result.skills[0]), null);
});

test('indexByDomain: groups correctly', async () => {
  const tmp = await mkTmp();
  const shipped = path.join(tmp, 'skills');
  await writeSkill(shipped, 'engineering', 'planner', { ...MIN_FM, name: 'planner' });
  await writeSkill(shipped, 'engineering', 'debugger', { ...MIN_FM, name: 'debugger' });
  await writeSkill(shipped, 'document', 'docx', { ...MIN_FM, name: 'docx' });
  const { skills } = await loadSkills({ shipped });
  const index = indexByDomain(skills);
  const doc = index.find(d => d.domain === 'document')!;
  const eng = index.find(d => d.domain === 'engineering')!;
  assert.equal(eng.skills.length, 2);
  assert.equal(doc.skills.length, 1);
});

test('defaultRoots: resolves paths relative to repoRoot + homeDir', () => {
  const roots = defaultRoots({
    repoRoot: '/repo',
    homeDir: '/home/me',
    workspaceRoot: '/ws'
  });
  assert.ok(roots.shipped.endsWith(path.join('repo', 'skills')));
  assert.ok(roots.vendored!.endsWith(path.join('repo', 'vendored-skills')));
  assert.ok(roots.user!.includes('gemma-agent'));
  assert.ok(roots.project!.includes('.agent'));
});

test('loadSkills: discovers the real shipped skills directory', async () => {
  // Integration: point the loader at the repo's own `skills/engineering/*` tree
  // authored in week 2. Guards against accidental SKILL.md regressions.
  // __dirname when compiled is out-test/test/; two levels up is the repo root.
  const repoRoot = path.resolve(__dirname, '..', '..');
  const roots: LoaderRoots = { shipped: path.join(repoRoot, 'skills') };
  const result = await loadSkills(roots);
  // Every error here is a regression in an authored skill — fail loudly.
  assert.deepEqual(result.errors, [], `SKILL.md errors: ${JSON.stringify(result.errors, null, 2)}`);
  const ids = new Set(result.skills.map(s => s.id));
  for (const required of [
    'planner', 'code-editor', 'test-writer', 'debugger',
    'refactor', 'explainer', 'verify', 'apply-patch'
  ]) {
    assert.ok(ids.has(required), `missing shipped skill "${required}"`);
  }
});
