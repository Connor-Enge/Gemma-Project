import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import {
  DEFAULT_TOOL_CALL_GRAMMAR,
  resolveGrammar,
  buildToolRestrictedGrammar,
  GrammarCoordinator
} from '../src/agent/grammar';

test('DEFAULT_TOOL_CALL_GRAMMAR contains tool_call rule and json structure', () => {
  assert.match(DEFAULT_TOOL_CALL_GRAMMAR, /toolcall\s*::=/);
  assert.match(DEFAULT_TOOL_CALL_GRAMMAR, /<tool_call name=/);
  assert.match(DEFAULT_TOOL_CALL_GRAMMAR, /^object\s+::=/m);
});

test('resolveGrammar: disabled → source=none', async () => {
  const r = await resolveGrammar({ enableGrammar: false });
  assert.equal(r.grammar, null);
  assert.equal(r.source, 'none');
});

test('resolveGrammar: enabled, no path → default grammar', async () => {
  const r = await resolveGrammar({ enableGrammar: true });
  assert.equal(r.source, 'default');
  assert.equal(r.grammar, DEFAULT_TOOL_CALL_GRAMMAR);
});

test('resolveGrammar: enabled with user file → reads body', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gemma-grammar-'));
  const p = path.join(tmp, 'g.gbnf');
  await fs.writeFile(p, 'root ::= "hi"', 'utf8');
  const r = await resolveGrammar({ enableGrammar: true, grammarPath: p });
  assert.equal(r.source, 'user-file');
  assert.equal(r.grammar, 'root ::= "hi"');
});

test('resolveGrammar: enabled with unreadable file → default + warning', async () => {
  const r = await resolveGrammar({ enableGrammar: true, grammarPath: '/does/not/exist.gbnf' });
  assert.equal(r.source, 'default');
  assert.match(r.warning || '', /could not be read/);
});

test('buildToolRestrictedGrammar: restricts name to alternatives', () => {
  const g = buildToolRestrictedGrammar(['readFile', 'writeFile']);
  assert.match(g, /^name\s+::=\s*"readFile" \| "writeFile"$/m);
  // Verify other rules are preserved.
  assert.match(g, /toolcall\s+::=/);
});

test('buildToolRestrictedGrammar: empty list falls through to default', () => {
  const g = buildToolRestrictedGrammar([]);
  assert.equal(g, DEFAULT_TOOL_CALL_GRAMMAR);
});

test('GrammarCoordinator: setActive + getActive + clear', () => {
  const c = new GrammarCoordinator();
  assert.equal(c.getActive().grammar, null);
  c.setActive({ grammar: 'root ::= "x"', source: 'skill' });
  assert.equal(c.getActive().source, 'skill');
  c.clear();
  assert.equal(c.getActive().grammar, null);
  assert.equal(c.getActive().source, 'none');
});
