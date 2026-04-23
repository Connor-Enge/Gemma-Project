// Tests for src/skills/activator.ts — Vertical C week 2.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import { loadSkills } from '../src/skills/loader';
import {
  activateSkill,
  deactivateSkill,
  listActive,
  _resetForTests as resetActive
} from '../src/skills/activator';
import {
  listTools,
  getTool,
  _resetForTests as resetTools,
  type ToolDefinition
} from '../src/agent/toolRegistry';
import type { OutMsg } from '../src/types';

async function mkTmp(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'gemma-activator-'));
}

async function writeSkillWithTools(root: string, name: string, toolBody: string): Promise<string> {
  const dir = path.join(root, 'engineering', name);
  await fs.mkdir(dir, { recursive: true });
  const fm = [
    '---',
    `name: ${name}`,
    'description: d',
    'allowed-tools: [finish]',
    'trigger-phrases: [x]',
    'source: custom',
    '---',
    'body'
  ].join('\n');
  await fs.writeFile(path.join(dir, 'SKILL.md'), fm, 'utf8');
  await fs.writeFile(path.join(dir, 'tools.js'), toolBody, 'utf8');
  return dir;
}

function collector(): { events: OutMsg[]; emit: (e: OutMsg) => void } {
  const events: OutMsg[] = [];
  return { events, emit: e => events.push(e) };
}

test.beforeEach(() => {
  resetActive();
  resetTools();
});

test('activateSkill: registers tools and emits skillActivation', async () => {
  const tmp = await mkTmp();
  const shipped = path.join(tmp, 'skills');
  await writeSkillWithTools(shipped, 'myskill', `
    module.exports.tools = [{
      name: 'mySkillTool',
      description: 'd',
      schema: {},
      handler: async () => ({ content: 'ok', isError: false }),
      provider: 'skill',
      requiresApproval: false
    }];
  `);
  const { skills } = await loadSkills({ shipped });
  assert.equal(skills.length, 1);

  const { events, emit } = collector();
  const handle = await activateSkill(skills[0], { emitEvent: emit }, { reason: 'test' });
  assert.equal(handle.id, 'myskill');
  assert.deepEqual(handle.registeredToolNames, ['mySkillTool']);
  assert.ok(getTool('mySkillTool'));
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'skillActivation');
});

test('deactivateSkill: unregisters tools and emits skillDeactivation', async () => {
  const tmp = await mkTmp();
  const shipped = path.join(tmp, 'skills');
  await writeSkillWithTools(shipped, 'myskill', `
    module.exports.tools = [{
      name: 'mySkillTool',
      description: 'd',
      schema: {},
      handler: async () => ({ content: '', isError: false }),
      provider: 'skill',
      requiresApproval: false
    }];
  `);
  const { skills } = await loadSkills({ shipped });
  const { events, emit } = collector();
  await activateSkill(skills[0], { emitEvent: emit }, { reason: 'test' });
  assert.ok(getTool('mySkillTool'));

  deactivateSkill('myskill', { emitEvent: emit });
  assert.equal(getTool('mySkillTool'), undefined);
  assert.equal(listActive().length, 0);
  assert.equal(events[events.length - 1].type, 'skillDeactivation');
});

test('activateSkill: second call is idempotent', async () => {
  const tmp = await mkTmp();
  const shipped = path.join(tmp, 'skills');
  await writeSkillWithTools(shipped, 'myskill', `
    module.exports.tools = [{
      name: 'mySkillTool',
      description: 'd',
      schema: {},
      handler: async () => ({ content: '', isError: false }),
      provider: 'skill',
      requiresApproval: false
    }];
  `);
  const { skills } = await loadSkills({ shipped });
  const { emit } = collector();
  const a = await activateSkill(skills[0], { emitEvent: emit }, { reason: 'x' });
  const b = await activateSkill(skills[0], { emitEvent: emit }, { reason: 'x' });
  assert.equal(a, b);
  assert.equal(listTools().length, 1);
});

test('activateSkill: namespaceTools prefixes names', async () => {
  const tmp = await mkTmp();
  const shipped = path.join(tmp, 'skills');
  await writeSkillWithTools(shipped, 'myskill', `
    module.exports.tools = [{
      name: 'doThing',
      description: 'd',
      schema: {},
      handler: async () => ({ content: '', isError: false }),
      provider: 'skill',
      requiresApproval: false
    }];
  `);
  const { skills } = await loadSkills({ shipped });
  const { emit } = collector();
  const h = await activateSkill(
    skills[0],
    { emitEvent: emit, namespaceTools: true },
    { reason: 'x' }
  );
  assert.deepEqual(h.registeredToolNames, ['myskill/doThing']);
  assert.ok(getTool('myskill/doThing'));
  assert.equal(getTool('doThing'), undefined);
});

test('activateSkill: skill without tools.js is prose-only (no tools registered)', async () => {
  const tmp = await mkTmp();
  const shipped = path.join(tmp, 'skills');
  const dir = path.join(shipped, 'engineering', 'proseonly');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, 'SKILL.md'),
    [
      '---',
      'name: proseonly',
      'description: d',
      'allowed-tools: [finish]',
      'trigger-phrases: [x]',
      'source: custom',
      '---',
      'body'
    ].join('\n'),
    'utf8'
  );
  const { skills } = await loadSkills({ shipped });
  const { emit } = collector();
  const h = await activateSkill(skills[0], { emitEvent: emit }, { reason: 'x' });
  assert.deepEqual(h.registeredToolNames, []);
});

test('activateSkill: rollback on registration failure', async () => {
  const tmp = await mkTmp();
  const shipped = path.join(tmp, 'skills');
  // Two tools with the same name = second registration throws.
  await writeSkillWithTools(shipped, 'myskill', `
    const t = {
      name: 'dup',
      description: 'd',
      schema: {},
      handler: async () => ({ content: '', isError: false }),
      provider: 'skill',
      requiresApproval: false
    };
    module.exports.tools = [t, t];
  `);
  const { skills } = await loadSkills({ shipped });
  const { emit } = collector();
  await assert.rejects(() =>
    activateSkill(skills[0], { emitEvent: emit }, { reason: 'x' })
  );
  assert.equal(getTool('dup'), undefined);
});
