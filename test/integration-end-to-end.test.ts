// Week 7 — end-to-end integration: real loader + real router + real
// activator + real tool registry on 20 representative user requests.
// No mocks. Uses only the shipped + vendored skill catalog.
//
// This does NOT exercise Gemma inference (that requires a running Ollama
// or llama.cpp instance). Instead it verifies that given a user message,
// the router picks the right skill, the skill activates cleanly against
// Vertical A's registry, and the activation emits the expected events.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'path';

import { loadSkills } from '../src/skills/loader';
import { configureRouter, route } from '../src/skills/router';
import {
  activateSkill,
  deactivateSkill,
  _resetForTests as resetActive
} from '../src/skills/activator';
import {
  _resetForTests as resetTools
} from '../src/agent/toolRegistry';
import type { OutMsg } from '../src/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface Scenario {
  message: string;
  expectedSkill: string | null;
  expectedDomain: string | null;
}

const SCENARIOS: Scenario[] = [
  { message: 'plan the migration from express to fastify', expectedSkill: 'planner', expectedDomain: 'engineering' },
  { message: 'debug the crash in auth.ts', expectedSkill: 'debugger', expectedDomain: 'engineering' },
  { message: 'rename getUser to fetchUser across the codebase', expectedSkill: 'refactor', expectedDomain: 'engineering' },
  { message: 'write tests for the authMiddleware function', expectedSkill: 'test-writer', expectedDomain: 'engineering' },
  { message: 'edit src/auth.ts to use bcrypt', expectedSkill: 'code-editor', expectedDomain: 'engineering' },
  { message: 'please verify the build and lint', expectedSkill: 'verify', expectedDomain: 'engineering' },
  { message: 'explain what the loader.ts does', expectedSkill: 'explainer', expectedDomain: 'engineering' },
  { message: 'apply this patch to src/foo.ts', expectedSkill: 'apply-patch', expectedDomain: 'engineering' },
  { message: 'review the recent PR changes', expectedSkill: 'code-reviewer', expectedDomain: 'engineering' },
  { message: 'what\'s the architecture for rate limiting here', expectedSkill: 'senior-architect', expectedDomain: 'engineering' },
  { message: 'add a new API endpoint for user export', expectedSkill: 'senior-backend', expectedDomain: 'engineering' },
  { message: 'update the React component to use hooks', expectedSkill: 'senior-frontend', expectedDomain: 'engineering' },
  { message: 'add a github actions workflow for tests', expectedSkill: 'senior-devops', expectedDomain: 'engineering' },
  { message: 'write a migration to add the email column', expectedSkill: 'migration-architect', expectedDomain: 'engineering' },
  { message: 'adversarial review of the token parser', expectedSkill: 'adversarial-reviewer', expectedDomain: 'engineering' },

  { message: 'draft a proposal docx for the Q4 plan', expectedSkill: 'docx', expectedDomain: 'document' },
  { message: 'draft an email to the team about the launch', expectedSkill: 'email-draft', expectedDomain: 'communication' },
  { message: 'write a PRD for the new onboarding feature', expectedSkill: 'product-manager-toolkit', expectedDomain: 'product' },
  { message: 'write some marketing copy for the launch', expectedSkill: 'copywriting', expectedDomain: 'marketing' },
  { message: 'calculate MRR for the last 12 months', expectedSkill: 'financial-analyst', expectedDomain: 'finance' }
];

async function loadAll() {
  const { skills, errors } = await loadSkills({
    shipped: path.join(REPO_ROOT, 'skills'),
    vendored: path.join(REPO_ROOT, 'vendored-skills')
  });
  assert.deepEqual(errors, [], `skill load errors: ${JSON.stringify(errors)}`);
  return skills;
}

test.beforeEach(() => {
  resetActive();
  resetTools();
});

test('E2E: loads all shipped+vendored skills without errors', async () => {
  const skills = await loadAll();
  assert.ok(skills.length >= 28, `expected >=28 skills, got ${skills.length}`);
  // Every skill has valid frontmatter + a body.
  for (const s of skills) {
    assert.ok(s.frontmatter.name);
    assert.ok(s.frontmatter.description);
    assert.ok(s.frontmatter.allowedTools.length > 0);
    assert.ok(s.frontmatter.triggerPhrases.length > 0);
    assert.ok(s.body.length > 0);
  }
});

test('E2E: 20 representative requests each route to the intended skill', async () => {
  const skills = await loadAll();
  configureRouter({ skills });

  const mismatches: string[] = [];
  for (const s of SCENARIOS) {
    const r = await route({ message: s.message });
    if (r.skillName !== s.expectedSkill || r.domain !== s.expectedDomain) {
      mismatches.push(
        `  "${s.message}" → got ${r.skillName}/${r.domain}, ` +
        `want ${s.expectedSkill}/${s.expectedDomain}`
      );
    }
  }
  assert.equal(
    mismatches.length, 0,
    `${mismatches.length}/${SCENARIOS.length} scenarios mis-routed:\n${mismatches.join('\n')}`
  );
});

test('E2E: router → activator → tool registry round-trips for a code-editor turn', async () => {
  const skills = await loadAll();
  configureRouter({ skills });
  const events: OutMsg[] = [];
  const emit = (e: OutMsg) => events.push(e);

  const r = await route({ message: 'edit src/user.ts to add the email field' });
  assert.equal(r.skillName, 'code-editor');

  const picked = skills.find(s => s.id === r.skillName)!;
  const handle = await activateSkill(picked, { emitEvent: emit }, { reason: r.reason });
  assert.equal(handle.id, 'code-editor');

  deactivateSkill(handle.id, { emitEvent: emit });
  const kinds = events.map(e => e.type);
  assert.deepEqual(kinds, ['skillActivation', 'skillDeactivation']);
});

test('E2E: domain gating — marketing disabled keeps the router off it', async () => {
  const skills = await loadAll();
  configureRouter({ skills, enabledDomains: ['engineering', 'document'] });
  const r = await route({ message: 'write marketing copy for the launch' });
  // Copywriting is gated out; either fall through to null or pick something
  // in an allowed domain. Either is acceptable; what's *not* acceptable is
  // picking the copywriting skill.
  assert.notEqual(r.skillName, 'copywriting');
});

test('E2E: sticky skill bias survives router re-entry', async () => {
  const skills = await loadAll();
  configureRouter({ skills });
  const r = await route({
    message: 'add another test for the refactor',
    activeSkill: 'test-writer'
  });
  assert.equal(r.skillName, 'test-writer');
});
