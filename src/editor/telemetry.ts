// Vertical B — telemetry (opt-in, local-only).
// See delivery-plan-three-verticals.md §5.3 Week 8+.
//
// Design:
//   - Gated by gemmaChatExp.telemetry.enabled (default false).
//   - Events are appended to .agent/telemetry.log in the workspace as JSON
//     lines. Nothing is sent over the network.
//   - Records only structural data: event name, timestamps, counts, durations.
//     No user content, model output, file paths beyond their extension, or
//     error messages.
//   - A hard ring-buffer sized LOG_MAX_BYTES so the file never grows without
//     bound; older bytes are rotated to .agent/telemetry.log.1.

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { getLogger } from '../log';

const LOG_REL = '.agent/telemetry.log';
const LOG_ROTATED_REL = '.agent/telemetry.log.1';
const LOG_MAX_BYTES = 1_000_000;

// Narrow the event surface on purpose — if an event doesn't match this shape,
// it's not logged. That's the privacy guarantee.
export type TelemetryEventName =
  | 'extension.activate'
  | 'chat.turn.start'
  | 'chat.turn.end'
  | 'agent.turn.start'
  | 'agent.turn.end'
  | 'agent.tool.call'
  | 'agent.approval.request'
  | 'agent.approval.resolve'
  | 'artifact.created'
  | 'history.open';

export interface TelemetryEvent {
  name: TelemetryEventName;
  ts: string;           // ISO-8601
  durationMs?: number;
  fileExt?: string;     // extension only — never the full path
  toolName?: string;
  approved?: boolean;
  approvalKind?: string;
  turnIteration?: number;
  errorKind?: 'timeout' | 'parse' | 'aborted' | 'unknown';
}

function isEnabled(): boolean {
  return vscode.workspace
    .getConfiguration('gemmaChatExp')
    .get<boolean>('telemetry.enabled', false);
}

function logPath(): string | null {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return null;
  return path.join(folder.uri.fsPath, LOG_REL);
}

function rotateIfNeeded(p: string): void {
  try {
    const st = fs.statSync(p);
    if (st.size < LOG_MAX_BYTES) return;
    const rotated = path.join(path.dirname(p), path.basename(LOG_ROTATED_REL));
    try { fs.unlinkSync(rotated); } catch { /* may not exist */ }
    fs.renameSync(p, rotated);
  } catch {
    // file doesn't exist yet — nothing to rotate
  }
}

export function recordTelemetry(event: TelemetryEvent): void {
  if (!isEnabled()) return;
  const p = logPath();
  if (!p) return;
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    rotateIfNeeded(p);
    const line = JSON.stringify({ ...event, ts: event.ts || new Date().toISOString() });
    fs.appendFileSync(p, line + '\n', 'utf-8');
  } catch (e) {
    getLogger().child('telemetry').warn('record failed', e as Error);
  }
}

export function telemetryStatusMessage(): string {
  return isEnabled()
    ? `Telemetry enabled — writing to ${LOG_REL} in the workspace.`
    : 'Telemetry disabled. Set gemmaChatExp.telemetry.enabled to opt in.';
}
