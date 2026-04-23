// Week 6 — activateSkill tool + grammar hot-swap tests.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import {
  _resetForTests as resetRegistry,
  registerTool,
  dispatch,
  getTool,
  type ToolContext
} from '../src/agent/toolRegistry';
import { activateSkillTool, deactivateAllSkills } from '../src/agent/tools/activateSkill';
import {
  setLoadedSkills,
  _resetForTests as resetSkillRegistry
} from '../src/skills/registry';
import { _resetForTests as resetActivator } from '../src/skills/activator';
import { defaultGrammarCoordinator } from '../src/agent/grammar';
import type { SkillRecord } from '../src/skills/loader';
import type { OutMsg } from '../src/types';

let tempDir: string;

function mkCtx(emit: (e: OutMsg) => void = () => undefined): ToolContext {
  return {
    sessionId: 's1',
    workspaceRoot: tempDir,
    signal: new AbortController().signal,
    emitEvent: emit
  };
}

function mkSkill(overrides: Partial<SkillRecord>): SkillRecord {
  return {
    id: 'test-skill',
    dir: tempDir,
    skillFile: 'SKILL.md',
    origin: 'shipped',
    frontmatter: {
      name: 'test-skill',
      description: 'A test skill',
      triggerPhrases: ['test'],
      priority: 'medium',
      modeRestrictions: null,
      domain: 'engineering'
    } as unknown as SkillRecord['frontmatter'],
    body: 'Test body.',
    grammarPath: null,
    hasToolsModule: false,
    ...overrides
  };
}

beforeEach(async () => {
  resetRegistry();
  resetSkillRegistry();
  resetActivator();
  defaultGrammarCoordinator.clear();
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gemma-activate-'));
});

after(async () => {
  try { await fs.rm(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('activateSkill: unknown name returns isError', async () => {
  registerTool(activateSkillTool);
  const r = await dispatch('activateSkill', { name: 'nope' }, mkCtx());
  assert.equal(r.isError, true);
  assert.match(r.content, /No skill found/);
});

test('activateSkill: known skill emits skillActivation and returns success', async () => {
  const skill = mkSkill({ id: 'planner' });
  setLoadedSkills([skill]);
  registerTool(activateSkillTool);
  const events: OutMsg[] = [];
  const r = await dispatch('activateSkill', { name: 'planner', reason: 'user asked' }, mkCtx(e => events.push(e)));
  assert.equal(r.isError, false);
  assert.match(r.content, /Activated skill "planner"/);
  const act = events.find(e => e.type === 'skillActivation');
  assert.ok(act);
  assert.equal((act as { name: string }).name, 'planner');
});

test('activateSkill: with grammar.gbnf swaps defaultGrammarCoordinator', async () => {
  const grammarPath = path.join(tempDir, 'g.gbnf');
  await fs.writeFile(grammarPath, 'root ::= "planner-out"', 'utf8');
  const skill = mkSkill({ id: 'grammar-skill', grammarPath });
  setLoadedSkills([skill]);
  registerTool(activateSkillTool);

  assert.equal(defaultGrammarCoordinator.getActive().grammar, null);
  const r = await dispatch('activateSkill', { name: 'grammar-skill' }, mkCtx());
  assert.equal(r.isError, false);
  assert.equal(defaultGrammarCoordinator.getActive().grammar, 'root ::= "planner-out"');
  assert.equal(defaultGrammarCoordinator.getActive().source, 'skill');
});

test('deactivateAllSkills: clears active list and grammar', async () => {
  const grammarPath = path.join(tempDir, 'g.gbnf');
  await fs.writeFile(grammarPath, 'root ::= "x"', 'utf8');
  const skill = mkSkill({ id: 's', grammarPath });
  setLoadedSkills([skill]);
  registerTool(activateSkillTool);
  await dispatch('activateSkill', { name: 's' }, mkCtx());
  assert.ok(defaultGrammarCoordinator.getActive().grammar);

  const events: OutMsg[] = [];
  deactivateAllSkills(e => events.push(e));
  assert.equal(defaultGrammarCoordinator.getActive().grammar, null);
  const deact = events.find(e => e.type === 'skillDeactivation');
  assert.ok(deact);
});

test('activateSkill: declared as a core tool (registered via registerCoreTools)', async () => {
  const { registerCoreTools } = await import('../src/agent/tools');
  registerCoreTools();
  const t = getTool('activateSkill');
  assert.ok(t);
  assert.equal(t!.provider, 'core');
  assert.equal(t!.requiresApproval, false);
});
