// Tests for src/skills/router.ts — Vertical C week 3.
// Includes the 100-query accuracy gate (target: 85%+ on rule-based).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'path';

import { loadSkills } from '../src/skills/loader';
import {
  configureRouter,
  route,
  ruleBased,
  type RouteInput
} from '../src/skills/router';
import { QUERIES } from './fixtures/router-queries';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

async function loadShipped() {
  const { skills, errors } = await loadSkills({
    shipped: path.join(REPO_ROOT, 'skills')
  });
  if (errors.length) throw new Error(`skill load errors: ${JSON.stringify(errors)}`);
  return skills;
}

test('route: returns neutral decision when router is unconfigured', async () => {
  configureRouter({ skills: [] });
  const r = await route({ message: 'anything' });
  assert.equal(r.skillName, null);
  assert.equal(r.confidence, 0);
});

test('route: configures with shipped skills and returns a match', async () => {
  const skills = await loadShipped();
  configureRouter({ skills });
  const r = await route({ message: 'refactor billing to remove duplication' });
  assert.equal(r.skillName, 'refactor');
  assert.ok(r.confidence >= 0.5);
  assert.equal(r.domain, 'engineering');
});

test('route: remote bridge unavailable falls back to rule-based silently', async () => {
  const skills = await loadShipped();
  const fakeBridge = {
    async call() { return { ok: false as const, code: 'unavailable', message: 'stub' }; },
    isAlive: () => false,
    isPermanentlyUnavailable: () => true,
    dispose: () => {}
  };
  // @ts-expect-error — ad-hoc fake, structural match on the methods we use.
  configureRouter({ skills, bridge: fakeBridge });
  const r = await route({ message: 'please verify the build and lint' });
  assert.equal(r.skillName, 'verify');
});

test('route: enabledDomains filters skills the router can pick', async () => {
  const skills = await loadShipped();
  configureRouter({ skills, enabledDomains: ['document'] }); // no engineering
  const r = await route({ message: 'refactor billing' });
  assert.equal(r.skillName, null);
});

test('route: sticky bonus keeps the active skill when the message could swing', async () => {
  const skills = await loadShipped();
  configureRouter({ skills });
  const ambiguous: RouteInput = {
    message: 'update the test for the refactor',
    activeSkill: 'test-writer'
  };
  // Both `test-writer` and `refactor` will match; sticky bonus tilts to
  // test-writer.
  const r = await route(ambiguous);
  assert.equal(r.skillName, 'test-writer');
});

test('ruleBased: null skill returns null decision at zero score', async () => {
  const skills = await loadShipped();
  const r = ruleBased({ message: 'completely unrelated text foo bar baz' }, skills);
  assert.equal(r.skillName, null);
  assert.ok(r.confidence <= 0.4);
});

test('ruleBased: 100-query fixture hits 85%+ accuracy on the shipped skills', async () => {
  const skills = await loadShipped();
  configureRouter({ skills });

  let correct = 0;
  let total = 0;
  const mismatches: string[] = [];

  for (const q of QUERIES) {
    total += 1;
    const r = await route({ message: q.message });
    if (r.skillName === q.expect) {
      correct += 1;
    } else {
      mismatches.push(`  "${q.message}" → got ${r.skillName ?? 'null'}, want ${q.expect ?? 'null'}`);
    }
  }

  const accuracy = correct / total;
  const report = `router accuracy: ${correct}/${total} = ${(accuracy * 100).toFixed(1)}%\n${mismatches.slice(0, 20).join('\n')}`;
  assert.ok(
    accuracy >= 0.85,
    `rule-based router below 85% target.\n${report}`
  );
});
