// Vertical B — unit tests for the diagnostics formatter.
// The reader itself needs the vscode API (available in extension host tests);
// here we only cover the pure formatting function used by the agent feed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatForAgent,
  type DiagnosticSummary
} from '../src/editor/diagnosticsFormat';

const sample: DiagnosticSummary[] = [
  {
    path: 'src/a.ts',
    severity: 'error',
    line: 10,
    column: 4,
    source: 'typescript',
    code: '2304',
    message: "Cannot find name 'foo'"
  },
  {
    path: 'src/a.ts',
    severity: 'warning',
    line: 12,
    column: 1,
    source: 'eslint',
    code: 'no-unused-vars',
    message: "'bar' is defined but never used"
  }
];

test('formatForAgent groups by file and includes severity + location', () => {
  const out = formatForAgent(sample);
  assert.ok(out.includes('=== src/a.ts (2) ==='));
  assert.ok(out.includes('ERROR'));
  assert.ok(out.includes('WARNING'));
  assert.ok(out.includes('10:4'));
  assert.ok(out.includes('[typescript 2304]'));
  assert.ok(out.includes("Cannot find name 'foo'"));
});

test('formatForAgent truncates past capChars with an explicit note', () => {
  const many: DiagnosticSummary[] = Array.from({ length: 200 }, (_, i) => ({
    path: `src/f${i}.ts`,
    severity: 'error',
    line: 1,
    column: 1,
    source: 'x',
    code: '',
    message: 'something is wrong here — please fix it'
  }));
  const out = formatForAgent(many, 500);
  assert.ok(out.length <= 500 + 200, `output should be capped, got ${out.length} chars`);
  assert.ok(out.includes('truncated at 500 chars'));
});

test('formatForAgent handles the empty set', () => {
  assert.equal(formatForAgent([]), 'No diagnostics reported.');
});
