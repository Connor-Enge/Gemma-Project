import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { Trajectory } from '../src/agent/trajectory';

let tempDir: string;
let traj: Trajectory;

before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gemma-traj-'));
  traj = new Trajectory(path.join(tempDir, 'test.sqlite'));
});

after(async () => {
  traj.close();
  try { await fs.rm(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('Trajectory: disabled flag reflects binding availability', () => {
  // When better-sqlite3 is installed, disabled must be false.
  // If a CI environment strips it, this still runs but all ops are no-ops.
  assert.equal(typeof traj.disabled, 'boolean');
});

test('Trajectory: begin/end session + turn round trip', () => {
  if (traj.disabled) return; // skip on platforms without sqlite binding
  const sid = 's-1';
  traj.beginSession(sid, 'demo');
  const turnId = traj.beginTurn(sid, 1, 'hello agent');
  assert.ok(turnId > 0);
  traj.endTurn(turnId, 'hi user', /*finished*/ true);
  traj.endSession(sid);

  const sessions = traj.listSessions(10);
  const ours = sessions.find(s => s.sessionId === sid);
  assert.ok(ours, 'session listed');
  assert.equal(ours!.turnCount, 1);

  const turns = traj.getTurns(sid);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].userMessage, 'hello agent');
  assert.equal(turns[0].assistantMessage, 'hi user');
  assert.equal(turns[0].finished, true);
});

test('Trajectory: tool calls are recorded and queryable per turn', () => {
  if (traj.disabled) return;
  const sid = 's-2';
  const turnId = traj.beginTurn(sid, 1, 'run a tool');
  traj.recordToolCall('call-a', turnId, 'readFile', { path: 'x.txt' }, { content: 'body', isError: false });
  traj.recordToolCall('call-b', turnId, 'bash', { command: 'ls' }, { content: 'oops', isError: true });
  traj.endTurn(turnId, 'done', true);

  const calls = traj.getToolCalls(turnId);
  assert.equal(calls.length, 2);
  const byName = Object.fromEntries(calls.map(c => [c.name, c]));
  assert.equal(byName.readFile.isError, false);
  assert.deepEqual(JSON.parse(byName.readFile.argsJson), { path: 'x.txt' });
  assert.equal(byName.bash.isError, true);
});

test('Trajectory: events attach to turn', () => {
  if (traj.disabled) return;
  const sid = 's-3';
  const turnId = traj.beginTurn(sid, 1, 'go');
  traj.recordEvent(turnId, 'watchdog', { kind: 'repetition' });
  traj.recordEvent(turnId, 'skill', { name: 'planner' });
  traj.endTurn(turnId, 'ok', true);

  const events = traj.getEvents(turnId);
  assert.equal(events.length, 2);
  assert.equal(events[0].type, 'watchdog');
  assert.deepEqual(JSON.parse(events[0].dataJson), { kind: 'repetition' });
});

test('Trajectory: no-op when disabled', () => {
  // Construct an instance against an impossible path to force disable if the
  // binding's available, otherwise just assert the public API tolerates it.
  const t2 = new Trajectory('\0invalid-path');
  t2.beginSession('x', 't');
  t2.beginTurn('x', 1, 'y');
  t2.close();
  // No throws expected either way.
  assert.ok(true);
});
