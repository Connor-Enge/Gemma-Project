import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Approvals } from '../src/agent/approvals';
import type { OutMsg } from '../src/types';

test('Approvals: emits approvalRequest on request()', () => {
  const events: OutMsg[] = [];
  const a = new Approvals(e => events.push(e));
  void a.request({ id: '1', kind: 'writeFile', summary: 's', detail: 'd' });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'approvalRequest');
});

test('Approvals: resolve() settles the matching promise with approved=true', async () => {
  const a = new Approvals(() => undefined);
  const p = a.request({ id: 'x', kind: 'bash', summary: '', detail: '' });
  a.resolve('x', true);
  const r = await p;
  assert.equal(r, true);
});

test('Approvals: resolve() with unknown id is a no-op', async () => {
  const a = new Approvals(() => undefined);
  a.resolve('nobody', true);
  assert.equal(a.pendingCount(), 0);
});

test('Approvals: cancelAll() denies every pending request', async () => {
  const a = new Approvals(() => undefined);
  const p1 = a.request({ id: '1', kind: 'x', summary: '', detail: '' });
  const p2 = a.request({ id: '2', kind: 'y', summary: '', detail: '' });
  assert.equal(a.pendingCount(), 2);
  a.cancelAll();
  assert.deepEqual(await Promise.all([p1, p2]), [false, false]);
  assert.equal(a.pendingCount(), 0);
});
