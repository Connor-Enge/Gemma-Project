// Vertical B — read_diagnostics tool registration.
// See delivery-plan-three-verticals.md §5.3 Week 3.
//
// Wires Vertical A's ToolRegistry (contract §2) to B's diagnostics reader.
// Registered at activation as provider='extension'.

import * as vscode from 'vscode';
import * as path from 'path';
import { registerTool, type ToolDefinition, type ToolResult } from '../agent/toolRegistry';
import {
  readDiagnostics,
  readWorkspaceDiagnostics,
  formatForAgent
} from './diagnosticsReader';

interface ReadDiagnosticsArgs {
  path?: string;   // workspace-relative; omit to read all workspace diagnostics
}

function parseArgs(raw: unknown): ReadDiagnosticsArgs {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  return { path: typeof obj.path === 'string' ? obj.path : undefined };
}

function resolveUri(relOrAbs: string): vscode.Uri | null {
  if (path.isAbsolute(relOrAbs)) return vscode.Uri.file(relOrAbs);
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return null;
  return vscode.Uri.joinPath(folder.uri, relOrAbs);
}

export function registerReadDiagnosticsTool(): void {
  const tool: ToolDefinition = {
    name: 'read_diagnostics',
    description:
      'Read lint / typecheck / compiler diagnostics for a file (or all open files). ' +
      'Returns a compact text summary grouped by file. Use this after edits to see ' +
      'if new errors appeared.',
    schema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description:
            'Optional. Workspace-relative or absolute file path. Omit to read every ' +
            'file with outstanding diagnostics.'
        }
      },
      additionalProperties: false
    },
    provider: 'extension',
    requiresApproval: false,
    handler: async (rawArgs: unknown): Promise<ToolResult> => {
      const cfg = vscode.workspace.getConfiguration('gemmaChatExp');
      if (!cfg.get<boolean>('editor.feedDiagnostics', true)) {
        return {
          content: 'Diagnostics feeding is disabled (gemmaChatExp.editor.feedDiagnostics=false).',
          isError: false
        };
      }
      const args = parseArgs(rawArgs);
      if (args.path) {
        const uri = resolveUri(args.path);
        if (!uri) {
          return { content: `No workspace folder — cannot resolve "${args.path}".`, isError: true };
        }
        const diags = readDiagnostics(uri);
        return { content: formatForAgent(diags), isError: false };
      }
      const diags = readWorkspaceDiagnostics();
      return { content: formatForAgent(diags), isError: false };
    }
  };

  try {
    registerTool(tool);
  } catch (e) {
    // Double-registration on extension reload is not fatal — the registry
    // is module-level state. Log for visibility and move on.
    const msg = (e as Error).message || String(e);
    if (!msg.includes('already registered')) throw e;
  }
}
