import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  repairJson,
  stripFence,
  stripPrePostJunk,
  stripLineComments,
  stripBlockComments,
  stripTrailingCommas,
  escapeBareControlChars,
  singleToDoubleQuotes,
  unwrapDoubleEncoded
} from '../src/agent/jsonRepair';

test('repairJson: clean JSON parses', () => {
  assert.deepEqual(repairJson('{"a":1}'), { a: 1 });
});

test('repairJson: empty / whitespace returns undefined', () => {
  assert.equal(repairJson(''), undefined);
  assert.equal(repairJson('   \n  '), undefined);
});

test('repairJson: trailing comma in object', () => {
  assert.deepEqual(repairJson('{"a":1,"b":2,}'), { a: 1, b: 2 });
});

test('repairJson: trailing comma in array', () => {
  assert.deepEqual(repairJson('{"items":[1,2,3,]}'), { items: [1, 2, 3] });
});

test('repairJson: line comment outside string', () => {
  assert.deepEqual(repairJson('{\n  // trailing comment\n  "a": 1\n}'), { a: 1 });
});

test('repairJson: block comment outside string', () => {
  assert.deepEqual(repairJson('{ /* hi */ "a": 1 }'), { a: 1 });
});

test('repairJson: single quotes converted', () => {
  assert.deepEqual(repairJson("{'a':'b'}"), { a: 'b' });
});

test('repairJson: bare newline inside string is escaped', () => {
  // A literal newline inside the JSON string: would normally throw.
  const raw = '{"content":"line1\nline2"}';
  assert.deepEqual(repairJson(raw), { content: 'line1\nline2' });
});

test('repairJson: ```json fenced wrapper is stripped', () => {
  const raw = '```json\n{"a":1}\n```';
  assert.deepEqual(repairJson(raw), { a: 1 });
});

test('repairJson: prose before/after the object is stripped', () => {
  const raw = 'sure thing! {"a":1,"b":"hi"} done.';
  assert.deepEqual(repairJson(raw), { a: 1, b: 'hi' });
});

test('repairJson: double-encoded JSON string is unwrapped', () => {
  const inner = JSON.stringify({ path: 'x.html', content: 'hi' });
  const wrapped = JSON.stringify(inner);
  assert.deepEqual(repairJson(wrapped), { path: 'x.html', content: 'hi' });
});

test('repairJson: writeFile-shaped body with backticks survives', () => {
  // The exact failure mode from the Gemma transcript: backticks inside a JS
  // template literal carried in a JSON content field. Backticks are valid raw
  // chars in JSON; the repair pipeline must not touch them.
  const body = '{"path":"hello.js","content":"const a = `Player 1\'s Turn`;"}';
  const out = repairJson(body) as { path: string; content: string };
  assert.equal(out.path, 'hello.js');
  assert.equal(out.content, "const a = `Player 1's Turn`;");
});

test('repairJson: combined trailing comma + bare newline + fence', () => {
  const raw = '```json\n{"path":"a.txt","content":"hi\nthere",}\n```';
  assert.deepEqual(repairJson(raw), { path: 'a.txt', content: 'hi\nthere' });
});

test('repairJson: returns undefined on hopeless garbage', () => {
  assert.equal(repairJson('not json at all !@#$%'), undefined);
});

// ─── component coverage ────────────────────────────────────────────────

test('stripFence: ```json wrapper', () => {
  assert.equal(stripFence('```json\n{"a":1}\n```'), '{"a":1}');
});

test('stripFence: ```tool_call wrapper', () => {
  assert.equal(stripFence('```tool_call\n{"a":1}\n```'), '{"a":1}');
});

test('stripFence: open fence with no close (truncated stream)', () => {
  assert.equal(stripFence('```json\n{"a":1}'), '{"a":1}');
});

test('stripPrePostJunk: cuts to balanced object', () => {
  assert.equal(stripPrePostJunk('hello {"a":1} done'), '{"a":1}');
});

test('stripLineComments: drops // ... but not inside strings', () => {
  assert.equal(
    stripLineComments('{"url":"http://x.test/y", // hi\n  "a":1}'),
    '{"url":"http://x.test/y", \n  "a":1}'
  );
});

test('stripBlockComments: drops /* ... */', () => {
  assert.equal(stripBlockComments('{/* x */ "a":1}'), '{ "a":1}');
});

test('stripTrailingCommas: only outside strings', () => {
  assert.equal(stripTrailingCommas('{"x":[1,2,], "y":"a,",}'), '{"x":[1,2], "y":"a,"}');
});

test('escapeBareControlChars: real newline in string → \\n', () => {
  assert.equal(escapeBareControlChars('{"a":"b\nc"}'), '{"a":"b\\nc"}');
});

test('escapeBareControlChars: leaves outside-string newlines alone', () => {
  assert.equal(escapeBareControlChars('{\n"a":1\n}'), '{\n"a":1\n}');
});

test('singleToDoubleQuotes: structural conversion', () => {
  assert.equal(singleToDoubleQuotes("{'a':'b'}"), '{"a":"b"}');
});

test("singleToDoubleQuotes: leaves contractions inside double-quoted strings", () => {
  assert.equal(
    singleToDoubleQuotes('{"a":"don\'t","b":"can\'t"}'),
    '{"a":"don\'t","b":"can\'t"}'
  );
});

test('unwrapDoubleEncoded: JSON-string-wrapped JSON', () => {
  const inner = '{"a":1}';
  const wrapped = JSON.stringify(inner);
  assert.equal(unwrapDoubleEncoded(wrapped), inner);
});

test('unwrapDoubleEncoded: pass-through on non-wrapped', () => {
  assert.equal(unwrapDoubleEncoded('{"a":1}'), '{"a":1}');
});
