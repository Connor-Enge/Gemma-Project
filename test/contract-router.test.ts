// Contract §3 — Router.
// See contracts.md §3. Shape + runtime. The stub in src/skills/router.ts throws today;
// this test passes once Vertical C wires in the routing subprocess (or a no-op fallback).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { route, type RouteDecision } from '../src/skills/router';

test('RouteDecision shape matches contract', () => {
  const d: RouteDecision = {
    domain: 'engineering',
    skillName: 'debugger',
    confidence: 0.91,
    reason: 'keyword match on "fix"'
  };
  assert.equal(d.domain, 'engineering');
  assert.ok(d.confidence >= 0 && d.confidence <= 1);
});

test('RouteDecision allows null domain + skill (no-match fallback)', () => {
  const d: RouteDecision = {
    domain: null,
    skillName: null,
    confidence: 0,
    reason: 'no router available'
  };
  assert.equal(d.domain, null);
});

test('route() resolves to a RouteDecision for trivial input', async () => {
  // Week 0: stub throws. Vertical C wk3: returns a real decision.
  const r = await route({ message: 'fix the bug in auth.py' });
  assert.equal(typeof r.reason, 'string');
  assert.ok(r.confidence >= 0 && r.confidence <= 1);
});
