// Vertical B — history tree view + session replay.
// See delivery-plan-three-verticals.md §5.1 Week 5.
//
// Tree view in the Gemma sidebar grouped by persona+domain+date. Clicking
// an entry fires gemmaChatExp.openSession which calls openSessionReplay().
// Replay is read-only: we push a `state` message with the historical
// messages and let media/chat.js's replayMessages() reconstruct the log.
//
// Source of truth: Vertical A's src/agent/trajectory.ts. If A hasn't shipped
// their real SQLite reader yet, we fall back to a JSONL file at
// .agent/trajectory/sessions.jsonl (single-writer append log) so B can ship.

import * as vscode from 'vscode';
import * as path from 'path';
import type { ChatViewProvider } from '../chatView';
import {
  listSessions as trajectoryListSessions,
  loadSessionMessages as trajectoryLoadSessionMessages,
  type TrajectorySessionSummary
} from '../agent/trajectory';

const TRAJECTORY_JSONL_REL = '.agent/trajectory/sessions.jsonl';

export interface HistoryEntry extends TrajectorySessionSummary {}

interface JsonlRow {
  sessionId: string;
  title?: string;
  createdAt?: string;
  persona?: string;
  domain?: string;
  role?: 'user' | 'assistant' | 'tool' | 'system';
  content?: string;
  toolName?: string;
}

async function readJsonlRows(): Promise<JsonlRow[]> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return [];
  const uri = vscode.Uri.joinPath(folder.uri, TRAJECTORY_JSONL_REL);
  try {
    const buf = await vscode.workspace.fs.readFile(uri);
    const text = new TextDecoder('utf-8').decode(buf);
    const rows: JsonlRow[] = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      try { rows.push(JSON.parse(line) as JsonlRow); }
      catch { /* skip malformed lines */ }
    }
    return rows;
  } catch {
    return [];
  }
}

async function listSessionsFallback(): Promise<HistoryEntry[]> {
  const rows = await readJsonlRows();
  const bySession = new Map<string, HistoryEntry>();
  for (const r of rows) {
    if (!r.sessionId) continue;
    const existing = bySession.get(r.sessionId);
    if (!existing) {
      bySession.set(r.sessionId, {
        sessionId: r.sessionId,
        title: r.title || r.sessionId,
        createdAt: r.createdAt || '',
        persona: r.persona,
        domain: r.domain,
        turnCount: r.role ? 1 : 0
      });
    } else if (r.role) {
      existing.turnCount = (existing.turnCount || 0) + 1;
    }
  }
  return Array.from(bySession.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function loadSessionMessagesFallback(
  sessionId: string
): Promise<Array<{ role: 'user' | 'assistant' | 'tool' | 'system'; content: string; toolName?: string }>> {
  const rows = await readJsonlRows();
  return rows
    .filter(r => r.sessionId === sessionId && r.role && typeof r.content === 'string')
    .map(r => ({ role: r.role!, content: r.content as string, toolName: r.toolName }));
}

async function listAllSessions(): Promise<HistoryEntry[]> {
  const viaA = await trajectoryListSessions().catch(() => []);
  if (viaA.length) return viaA;
  return listSessionsFallback();
}

async function loadAllMessages(
  sessionId: string
): Promise<Array<{ role: 'user' | 'assistant' | 'tool' | 'system'; content: string; toolName?: string }>> {
  const viaA = await trajectoryLoadSessionMessages(sessionId).catch(() => []);
  if (viaA.length) return viaA;
  return loadSessionMessagesFallback(sessionId);
}

function groupLabel(entry: HistoryEntry): string {
  const date = (entry.createdAt || '').slice(0, 10) || 'no-date';
  const persona = entry.persona || 'no-persona';
  const domain = entry.domain || 'no-domain';
  return `${date} · ${persona} · ${domain}`;
}

type TreeNode =
  | { kind: 'group'; label: string; entries: HistoryEntry[] }
  | { kind: 'entry'; entry: HistoryEntry };

export class HistoryTreeProvider implements vscode.TreeDataProvider<TreeNode> {
  public static readonly viewId = 'gemmaChatExp.historyView';

  private readonly _onDidChange = new vscode.EventEmitter<TreeNode | void>();
  public readonly onDidChangeTreeData = this._onDidChange.event;

  refresh(): void { this._onDidChange.fire(); }

  getTreeItem(node: TreeNode): vscode.TreeItem {
    if (node.kind === 'group') {
      const item = new vscode.TreeItem(
        `${node.label}  (${node.entries.length})`,
        vscode.TreeItemCollapsibleState.Expanded
      );
      item.contextValue = 'historyGroup';
      return item;
    }
    const e = node.entry;
    const item = new vscode.TreeItem(e.title || e.sessionId);
    item.id = e.sessionId;
    item.description = `${e.turnCount ?? '?'} turn${(e.turnCount ?? 0) === 1 ? '' : 's'}`;
    item.tooltip = `${e.sessionId} · ${e.createdAt || 'unknown date'}`;
    item.command = {
      command: 'gemmaChatExp.openSession',
      title: 'Open Session',
      arguments: [e.sessionId]
    };
    item.contextValue = 'historyEntry';
    return item;
  }

  async getChildren(node?: TreeNode): Promise<TreeNode[]> {
    if (!node) {
      const entries = await listAllSessions();
      const groups = new Map<string, HistoryEntry[]>();
      for (const e of entries) {
        const g = groupLabel(e);
        const list = groups.get(g) ?? [];
        list.push(e);
        groups.set(g, list);
      }
      return Array.from(groups, ([label, list]) => ({ kind: 'group', label, entries: list }));
    }
    if (node.kind === 'group') {
      return node.entries.map(entry => ({ kind: 'entry', entry }));
    }
    return [];
  }
}

// Session replay: push a `state` message with the historical messages and
// let chat.js's replayMessages() do the DOM reconstruction.
export async function openSessionReplay(
  sessionId: string,
  chatProvider: ChatViewProvider
): Promise<void> {
  if (!sessionId) {
    vscode.window.showWarningMessage('openSession called without a session id.');
    return;
  }
  const messages = await loadAllMessages(sessionId);
  if (!messages.length) {
    vscode.window.showInformationMessage(
      `Session "${sessionId}" has no recorded messages yet. ` +
      `Vertical A's trajectory writer may not be active — falling back to ${TRAJECTORY_JSONL_REL} produced nothing.`
    );
    return;
  }
  chatProvider.focus();
  await vscode.commands.executeCommand('workbench.view.extension.gemmaChatExp');
  // Replay goes through the `state` channel — the webview handler
  // `handlers.state` calls replayMessages(m.messages) and drops runtime refs
  // from the previous session. We pass messages in the shape chat.js expects.
  chatProvider.postReplayState(sessionId, messages);
}
