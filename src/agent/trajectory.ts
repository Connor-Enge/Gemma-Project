// Trajectory logging — Vertical A, Week 4.
//
// SQLite-backed per-session log of turns, tool calls, and events. Exposes a
// query API that Vertical B's history view consumes (delivery plan §4.1 and
// §5.1 Week 5 / §5.3).
//
// Design:
//  - better-sqlite3 (synchronous, no server, fast enough for this workload).
//  - WAL mode + 10k turns/session cap with rolling truncation (plan §9).
//  - Require is guarded so the extension still activates if the native binding
//    fails to load; we then fall back to a no-op trajectory and surface a
//    warning rather than breaking chat.
//
// Back-compat exports: historyView.ts (B) imports `listSessions`,
// `loadSessionMessages`, and `TrajectorySessionSummary`. Those are kept as
// module-level functions that read from the singleton db.

import * as fs from 'fs';
import * as path from 'path';

// ─── Row shapes (internal API consumed by the agent loop) ─────────────

export interface SessionRow {
  sessionId: string;
  title: string;
  startedAt: string;
  endedAt: string | null;
  turnCount: number;
}

export interface TurnRow {
  turnId: number;
  sessionId: string;
  iteration: number;
  userMessage: string;
  assistantMessage: string | null;
  startedAt: string;
  endedAt: string | null;
  finished: boolean;
}

export interface ToolCallRow {
  callId: string;
  turnId: number;
  name: string;
  argsJson: string;
  resultContent: string | null;
  isError: boolean;
  startedAt: string;
  endedAt: string | null;
}

export interface EventRow {
  eventId: number;
  turnId: number;
  type: string;
  dataJson: string;
  createdAt: string;
}

// ─── Back-compat shape consumed by Vertical B's historyView.ts ────────

export interface TrajectorySessionSummary {
  sessionId: string;
  title: string;
  createdAt: string;
  persona?: string;
  domain?: string;
  turnCount?: number;
}

// ─── Schema ──────────────────────────────────────────────────────────

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions(started_at DESC);

CREATE TABLE IF NOT EXISTS turns (
  turn_id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  iteration INTEGER NOT NULL,
  user_message TEXT NOT NULL,
  assistant_message TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  finished INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_turns_session ON turns(session_id, iteration);

CREATE TABLE IF NOT EXISTS tool_calls (
  call_id TEXT PRIMARY KEY,
  turn_id INTEGER NOT NULL REFERENCES turns(turn_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  args_json TEXT NOT NULL,
  result_content TEXT,
  is_error INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tool_calls_turn ON tool_calls(turn_id);

CREATE TABLE IF NOT EXISTS events (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  turn_id INTEGER NOT NULL REFERENCES turns(turn_id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  data_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_turn ON events(turn_id);
`;

const MAX_TURNS_PER_SESSION = 10_000;

// ─── Trajectory class ────────────────────────────────────────────────

export class Trajectory {
  // `any` here avoids a hard compile dependency on better-sqlite3's types in
  // environments where the native binding isn't loadable (test-land, certain CI
  // runners). Runtime type safety is maintained by the narrow method surface.
  private db: any;
  public readonly disabled: boolean;

  constructor(dbPath: string) {
    let Database: any;
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      Database = require('better-sqlite3');
    } catch {
      this.disabled = true;
      this.db = null;
      return;
    }
    try {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      this.db = new Database(dbPath);
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('foreign_keys = ON');
      this.db.exec(SCHEMA);
      this.disabled = false;
    } catch {
      this.disabled = true;
      this.db = null;
    }
  }

  beginSession(sessionId: string, title: string): void {
    if (this.disabled) return;
    this.db.prepare(
      'INSERT OR IGNORE INTO sessions (session_id, title, started_at) VALUES (?, ?, ?)'
    ).run(sessionId, title, nowIso());
  }

  endSession(sessionId: string): void {
    if (this.disabled) return;
    this.db.prepare('UPDATE sessions SET ended_at = ? WHERE session_id = ?').run(nowIso(), sessionId);
  }

  beginTurn(sessionId: string, iteration: number, userMessage: string): number {
    if (this.disabled) return -1;
    this.beginSession(sessionId, userMessage.slice(0, 80) || 'Untitled');
    const info = this.db.prepare(
      'INSERT INTO turns (session_id, iteration, user_message, started_at) VALUES (?, ?, ?, ?)'
    ).run(sessionId, iteration, userMessage, nowIso());
    const id = Number(info.lastInsertRowid);
    this.enforceTurnCap(sessionId);
    return id;
  }

  endTurn(turnId: number, assistantMessage: string, finished: boolean): void {
    if (this.disabled || turnId < 0) return;
    this.db.prepare(
      'UPDATE turns SET assistant_message = ?, ended_at = ?, finished = ? WHERE turn_id = ?'
    ).run(assistantMessage, nowIso(), finished ? 1 : 0, turnId);
  }

  recordToolCall(
    callId: string,
    turnId: number,
    name: string,
    args: unknown,
    result: { content: string; isError: boolean }
  ): void {
    if (this.disabled || turnId < 0) return;
    this.db.prepare(
      'INSERT OR REPLACE INTO tool_calls (call_id, turn_id, name, args_json, result_content, is_error, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(callId, turnId, name, JSON.stringify(args), result.content, result.isError ? 1 : 0, nowIso(), nowIso());
  }

  recordEvent(turnId: number, type: string, data: unknown): void {
    if (this.disabled || turnId < 0) return;
    this.db.prepare(
      'INSERT INTO events (turn_id, type, data_json, created_at) VALUES (?, ?, ?, ?)'
    ).run(turnId, type, JSON.stringify(data), nowIso());
  }

  listSessions(limit = 100): SessionRow[] {
    if (this.disabled) return [];
    return this.db.prepare(
      `SELECT s.session_id AS sessionId, s.title, s.started_at AS startedAt, s.ended_at AS endedAt,
              (SELECT COUNT(*) FROM turns t WHERE t.session_id = s.session_id) AS turnCount
         FROM sessions s
         ORDER BY s.started_at DESC
         LIMIT ?`
    ).all(limit);
  }

  getTurns(sessionId: string): TurnRow[] {
    if (this.disabled) return [];
    return this.db.prepare(
      `SELECT turn_id AS turnId, session_id AS sessionId, iteration,
              user_message AS userMessage, assistant_message AS assistantMessage,
              started_at AS startedAt, ended_at AS endedAt, finished
         FROM turns
         WHERE session_id = ?
         ORDER BY iteration ASC`
    ).all(sessionId).map((r: any) => ({ ...r, finished: !!r.finished }));
  }

  getToolCalls(turnId: number): ToolCallRow[] {
    if (this.disabled) return [];
    return this.db.prepare(
      `SELECT call_id AS callId, turn_id AS turnId, name, args_json AS argsJson,
              result_content AS resultContent, is_error AS isError,
              started_at AS startedAt, ended_at AS endedAt
         FROM tool_calls
         WHERE turn_id = ?
         ORDER BY started_at ASC`
    ).all(turnId).map((r: any) => ({ ...r, isError: !!r.isError }));
  }

  getEvents(turnId: number): EventRow[] {
    if (this.disabled) return [];
    return this.db.prepare(
      `SELECT event_id AS eventId, turn_id AS turnId, type, data_json AS dataJson, created_at AS createdAt
         FROM events
         WHERE turn_id = ?
         ORDER BY event_id ASC`
    ).all(turnId);
  }

  close(): void {
    if (this.disabled) return;
    this.db.close();
  }

  private enforceTurnCap(sessionId: string): void {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM turns WHERE session_id = ?').get(sessionId);
    const cnt = Number(row?.cnt || 0);
    if (cnt > MAX_TURNS_PER_SESSION) {
      const drop = cnt - MAX_TURNS_PER_SESSION;
      this.db.prepare(
        `DELETE FROM turns
           WHERE turn_id IN (
             SELECT turn_id FROM turns WHERE session_id = ? ORDER BY iteration ASC LIMIT ?
           )`
      ).run(sessionId, drop);
    }
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

// ─── Singleton + helpers ─────────────────────────────────────────────

let singleton: Trajectory | null = null;
let singletonPath: string | null = null;

export function getTrajectory(storagePath: string): Trajectory {
  if (singleton && singletonPath === storagePath) return singleton;
  if (singleton) singleton.close();
  singletonPath = storagePath;
  const dbPath = path.join(storagePath, 'trajectory.sqlite');
  singleton = new Trajectory(dbPath);
  return singleton;
}

export function closeTrajectory(): void {
  if (singleton) {
    singleton.close();
    singleton = null;
    singletonPath = null;
  }
}

// Default VS Code-backed storage path. Extension.ts sets this on activate().
let contextStoragePath: string | null = null;
export function setTrajectoryStoragePath(p: string): void {
  contextStoragePath = p;
}

function trajectoryOrNull(): Trajectory | null {
  if (!contextStoragePath) return null;
  return getTrajectory(contextStoragePath);
}

// ─── Back-compat functions used by Vertical B's historyView.ts ────────

export async function listSessions(): Promise<TrajectorySessionSummary[]> {
  const t = trajectoryOrNull();
  if (!t || t.disabled) return [];
  return t.listSessions(200).map(r => ({
    sessionId: r.sessionId,
    title: r.title,
    createdAt: r.startedAt,
    turnCount: r.turnCount
  }));
}

export async function loadSessionMessages(sessionId: string): Promise<
  Array<{ role: 'user' | 'assistant' | 'tool' | 'system'; content: string; toolName?: string }>
> {
  const t = trajectoryOrNull();
  if (!t || t.disabled) return [];
  const turns = t.getTurns(sessionId);
  const messages: Array<{ role: 'user' | 'assistant' | 'tool' | 'system'; content: string; toolName?: string }> = [];
  for (const turn of turns) {
    messages.push({ role: 'user', content: turn.userMessage });
    const calls = t.getToolCalls(turn.turnId);
    for (const c of calls) {
      messages.push({ role: 'tool', content: c.resultContent || '', toolName: c.name });
    }
    if (turn.assistantMessage) {
      messages.push({ role: 'assistant', content: turn.assistantMessage });
    }
  }
  return messages;
}

// Preserved from B's stub: the command handler routed through
// `gemmaChatExp.openTrajectory`. `vscode` is required lazily so this module
// remains importable in test-land where the `vscode` shim is not available.
export async function openTrajectoryView(): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const vscode = require('vscode') as typeof import('vscode');
  const t = trajectoryOrNull();
  if (!t || t.disabled) {
    vscode.window.showWarningMessage(
      'Trajectory database is unavailable (better-sqlite3 failed to load). Agent will still run; history view disabled.'
    );
    return;
  }
  const sessions = t.listSessions(10);
  if (sessions.length === 0) {
    vscode.window.showInformationMessage('No sessions logged yet. Start an agent turn with agent mode enabled to begin recording.');
    return;
  }
  const items = sessions.map(s => ({
    label: s.title,
    description: `${s.turnCount} turn${s.turnCount === 1 ? '' : 's'} · ${s.startedAt}`,
    detail: s.sessionId
  }));
  const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Open session trajectory' });
  if (pick) {
    await vscode.commands.executeCommand('gemmaChatExp.openSession', pick.detail);
  }
}
