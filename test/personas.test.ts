// Tests for src/skills/personas.ts + persona bias in the router. Week 9+.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'path';

import { PERSONAS, personaSpec, biasFor } from '../src/skills/personas';
import { loadSkills } from '../src/skills/loader';
import { configureRouter, route } from '../src/skills/router';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('PERSONAS: 8 personas, unique ids, custom is always last', () => {
  assert.equal(PERSONAS.length, 8);
  const ids = PERSONAS.map(p => p.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids[ids.length - 1], 'custom');
});

test('personaSpec: returns spec by id; undefined is safe', () => {
  assert.equal(personaSpec('solo-founder')?.id, 'solo-founder');
  assert.equal(personaSpec('does-not-exist'), undefined);
  assert.equal(personaSpec(undefined), undefined);
});

test('biasFor: neutral 1.0 for unknown persona or missing domain', () => {
  assert.equal(biasFor(undefined, 'engineering'), 1.0);
  assert.equal(biasFor('solo-founder', null), 1.0);
  assert.equal(biasFor('unknown', 'engineering'), 1.0);
  assert.equal(biasFor('custom', 'engineering'), 1.0);
});

test('biasFor: returns configured bias', () => {
  assert.equal(biasFor('solo-founder', 'engineering'), 1.3);
  assert.equal(biasFor('growth-marketer', 'marketing'), 1.5);
});

test('router: growth-marketer persona tilts toward marketing on ambiguous query', async () => {
  const { skills } = await loadSkills({
    shipped: path.join(REPO_ROOT, 'skills'),
    vendored: path.join(REPO_ROOT, 'vendored-skills')
  });
  configureRouter({ skills });

  // "write copy for the new feature" — ambiguous: copywriting (marketing)
  // vs test-writer (engineering, via "write" token). Persona should swing
  // it firmly to copywriting.
  const r = await route({
    message: 'write copy for the new feature',
    activePersona: 'growth-marketer'
  });
  assert.equal(r.skillName, 'copywriting');
  assert.equal(r.domain, 'marketing');
});

test('router: enterprise-engineer persona surfaces regulatory when keywords hint', async () => {
  const { skills } = await loadSkills({
    shipped: path.join(REPO_ROOT, 'skills'),
    vendored: path.join(REPO_ROOT, 'vendored-skills')
  });
  configureRouter({ skills });

  // No regulatory skill is shipped yet, but ensure persona doesn't break
  // routing for normal engineering queries.
  const r = await route({
    message: 'refactor the billing module',
    activePersona: 'enterprise-engineer'
  });
  assert.equal(r.skillName, 'refactor');
});
