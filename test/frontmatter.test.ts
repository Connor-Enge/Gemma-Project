// Tests for src/skills/frontmatter.ts — Vertical C week 1 deliverable.
// Locks the SKILL.md frontmatter schema against §22.2 of the research doc.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSkill,
  validateFrontmatter,
  type SkillFrontmatter
} from '../src/skills/frontmatter';

const FULL = `---
name: rag-architect
description: Design RAG pipelines, optimize retrieval strategies, choose embedding models.
allowed-tools: [read_file, grep, list_dir, write_file, bash, finish]
grammar: grammar.gbnf
trigger-phrases: [RAG, retrieval, embedding, vector search, chunking]
priority: medium
fine-tune-tag: rag-architect-v1
mode-restrictions: []
source: upstream-alirezarezvani@v2.0.0
---
# RAG architect

Body goes here.
`;

test('parseSkill: full frontmatter parses cleanly', () => {
  const result = parseSkill(FULL);
  assert.deepEqual(result.errors, []);
  assert.ok(result.frontmatter);
  const fm = result.frontmatter as SkillFrontmatter;
  assert.equal(fm.name, 'rag-architect');
  assert.equal(fm.description, 'Design RAG pipelines, optimize retrieval strategies, choose embedding models.');
  assert.deepEqual(fm.allowedTools, ['read_file', 'grep', 'list_dir', 'write_file', 'bash', 'finish']);
  assert.equal(fm.grammar, 'grammar.gbnf');
  assert.deepEqual(fm.triggerPhrases, ['RAG', 'retrieval', 'embedding', 'vector search', 'chunking']);
  assert.equal(fm.priority, 'medium');
  assert.equal(fm.fineTuneTag, 'rag-architect-v1');
  assert.deepEqual(fm.modeRestrictions, []);
  assert.equal(fm.source, 'upstream-alirezarezvani@v2.0.0');
});

test('parseSkill: body is returned separately', () => {
  const result = parseSkill(FULL);
  assert.match(result.body, /^# RAG architect/);
});

test('parseSkill: minimal (Anthropic-style) frontmatter gets defaults', () => {
  const src = `---
name: hello
description: A greeting skill.
allowed-tools: [finish]
trigger-phrases: [hello, hi]
source: custom
---
body`;
  const result = parseSkill(src);
  assert.deepEqual(result.errors, []);
  assert.ok(result.frontmatter);
  const fm = result.frontmatter as SkillFrontmatter;
  assert.equal(fm.priority, 'medium');
  assert.deepEqual(fm.modeRestrictions, []);
  assert.equal(fm.grammar, undefined);
});

test('parseSkill: missing delimiters = error', () => {
  const result = parseSkill('no frontmatter here\njust body');
  assert.ok(result.errors.length > 0);
  assert.equal(result.frontmatter, null);
});

test('parseSkill: rejects unknown keys', () => {
  const src = `---
name: x
description: y
allowed-tools: [finish]
trigger-phrases: [x]
source: custom
bogus-field: nope
---
body`;
  const result = parseSkill(src);
  assert.ok(result.errors.some(e => e.includes('bogus-field')));
});

test('parseSkill: rejects bad priority', () => {
  const src = `---
name: x
description: y
allowed-tools: [finish]
trigger-phrases: [x]
priority: ultra
source: custom
---
body`;
  const result = parseSkill(src);
  assert.ok(result.errors.some(e => e.includes('priority')));
});

test('parseSkill: rejects bad mode-restrictions value', () => {
  const src = `---
name: x
description: y
allowed-tools: [finish]
trigger-phrases: [x]
mode-restrictions: [offline]
source: custom
---
body`;
  const result = parseSkill(src);
  assert.ok(result.errors.some(e => e.includes('modeRestrictions')));
});

test('parseSkill: rejects invalid skill name (spaces)', () => {
  const src = `---
name: bad name
description: y
allowed-tools: [finish]
trigger-phrases: [x]
source: custom
---
body`;
  const result = parseSkill(src);
  assert.ok(result.errors.some(e => e.includes('name')));
});

test('parseSkill: boolean disable-model-invocation is accepted', () => {
  const src = `---
name: x
description: y
allowed-tools: [finish]
trigger-phrases: [x]
source: custom
disable-model-invocation: true
---
body`;
  const result = parseSkill(src);
  assert.deepEqual(result.errors, []);
  assert.equal(result.frontmatter?.disableModelInvocation, true);
});

test('parseSkill: quoted description with a colon parses', () => {
  const src = `---
name: x
description: "Handles: complex cases"
allowed-tools: [finish]
trigger-phrases: [x]
source: custom
---
body`;
  const result = parseSkill(src);
  assert.deepEqual(result.errors, []);
  assert.equal(result.frontmatter?.description, 'Handles: complex cases');
});

test('parseSkill: inline comment is stripped', () => {
  const src = `---
name: x
description: y  # this is a comment
allowed-tools: [finish]
trigger-phrases: [x]
source: custom
---
body`;
  const result = parseSkill(src);
  assert.deepEqual(result.errors, []);
  assert.equal(result.frontmatter?.description, 'y');
});

test('parseSkill: empty array value is accepted', () => {
  const src = `---
name: x
description: y
allowed-tools: [finish]
trigger-phrases: [x]
mode-restrictions: []
source: custom
---
body`;
  const result = parseSkill(src);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.frontmatter?.modeRestrictions, []);
});

test('validateFrontmatter: returns [] for well-formed object', () => {
  const fm: SkillFrontmatter = {
    name: 'good',
    description: 'd',
    allowedTools: ['finish'],
    triggerPhrases: ['g'],
    priority: 'low',
    modeRestrictions: ['code'],
    source: 'custom'
  };
  assert.deepEqual(validateFrontmatter(fm), []);
});

test('validateFrontmatter: flags missing required fields', () => {
  const bad = { name: 'x' };
  const errs = validateFrontmatter(bad);
  assert.ok(errs.length >= 4, `expected many errors, got ${errs.length}`);
});
