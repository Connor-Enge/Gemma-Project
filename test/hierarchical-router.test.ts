// Tests for hierarchicalRoute + the 12-domain taxonomy. Vertical C week 4.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'path';

import { loadSkills } from '../src/skills/loader';
import { hierarchicalRoute, configureRouter, route } from '../src/skills/router';
import { DOMAINS, scoreDomains, isKnownDomain, domainSpec } from '../src/skills/domains';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

async function loadShipped() {
  const { skills, errors } = await loadSkills({
    shipped: path.join(REPO_ROOT, 'skills')
  });
  if (errors.length) throw new Error(`skill load errors: ${JSON.stringify(errors)}`);
  return skills;
}

test('DOMAINS: 12 total, unique ids, every id round-trips', () => {
  assert.equal(DOMAINS.length, 12);
  const ids = DOMAINS.map(d => d.id);
  const unique = new Set(ids);
  assert.equal(ids.length, unique.size);
  for (const id of ids) {
    assert.ok(isKnownDomain(id));
    assert.equal(domainSpec(id)?.id, id);
  }
});

test('DOMAINS: regulatory is opt-in', () => {
  assert.equal(domainSpec('regulatory')?.optIn, true);
});

test('scoreDomains: engineering wins on a coding message', () => {
  const scores = scoreDomains('refactor the billing code to remove duplication');
  assert.ok(scores.length > 0);
  assert.equal(scores[0].domain, 'engineering');
});

test('scoreDomains: empty string returns empty list', () => {
  assert.deepEqual(scoreDomains(''), []);
});

test('hierarchicalRoute: narrows to engineering first, picks skill inside', async () => {
  const skills = await loadShipped();
  const r = hierarchicalRoute({ message: 'debug the crash in auth.ts' }, skills);
  assert.equal(r.skillName, 'debugger');
  assert.match(r.reason, /domain=engineering/);
});

test('hierarchicalRoute: falls back to flat scan when no domain matches', async () => {
  const skills = await loadShipped();
  // "plan" alone has no engineering keyword but is a trigger for planner.
  // Domain classifier should find nothing; flat fallback should match planner.
  const r = hierarchicalRoute({ message: 'plan a rollout' }, skills);
  assert.equal(r.skillName, 'planner');
});

test('hierarchicalRoute: no-signal message returns null decision', async () => {
  const skills = await loadShipped();
  const r = hierarchicalRoute({ message: 'hello there' }, skills);
  assert.equal(r.skillName, null);
});

test('route: hierarchical path keeps 85%+ accuracy on the fixture', async () => {
  const { QUERIES } = await import('./fixtures/router-queries');
  const skills = await loadShipped();
  configureRouter({ skills });
  let correct = 0;
  for (const q of QUERIES) {
    const r = await route({ message: q.message });
    if (r.skillName === q.expect) correct++;
  }
  const acc = correct / QUERIES.length;
  assert.ok(acc >= 0.85, `accuracy ${(acc * 100).toFixed(1)}% below 85%`);
});
