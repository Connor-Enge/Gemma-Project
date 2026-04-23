// Vertical B — diagnostics reader.
// See delivery-plan-three-verticals.md §5.1. Week 3.
//
// Reads vscode.languages.getDiagnostics and returns DiagnosticSummary[].
// Pure formatting lives in diagnosticsFormat.ts so tests can exercise it
// without loading the vscode module.

import * as vscode from 'vscode';
import { type DiagnosticSummary, formatForAgent } from './diagnosticsFormat';

export { formatForAgent };
export type { DiagnosticSummary };

const MAX_DIAGS_PER_FILE = 50;
const MAX_TOTAL_DIAGS = 200;
const MAX_MESSAGE_CHARS = 400;

function severityLabel(s: vscode.DiagnosticSeverity): DiagnosticSummary['severity'] {
  switch (s) {
    case vscode.DiagnosticSeverity.Error: return 'error';
    case vscode.DiagnosticSeverity.Warning: return 'warning';
    case vscode.DiagnosticSeverity.Information: return 'information';
    case vscode.DiagnosticSeverity.Hint: return 'hint';
    default: return 'information';
  }
}

function codeToString(code: vscode.Diagnostic['code']): string {
  if (code == null) return '';
  if (typeof code === 'string') return code;
  if (typeof code === 'number') return String(code);
  return String(code.value ?? '');
}

function toSummary(uri: vscode.Uri, d: vscode.Diagnostic): DiagnosticSummary {
  const msg = d.message.length > MAX_MESSAGE_CHARS
    ? d.message.slice(0, MAX_MESSAGE_CHARS - 1) + '…'
    : d.message;
  return {
    path: vscode.workspace.asRelativePath(uri, false),
    severity: severityLabel(d.severity),
    line: d.range.start.line + 1,
    column: d.range.start.character + 1,
    source: d.source || '',
    code: codeToString(d.code),
    message: msg
  };
}

export function readDiagnostics(uri: vscode.Uri): DiagnosticSummary[] {
  const diags = vscode.languages.getDiagnostics(uri).slice(0, MAX_DIAGS_PER_FILE);
  return diags.map(d => toSummary(uri, d));
}

export function readWorkspaceDiagnostics(): DiagnosticSummary[] {
  const all: DiagnosticSummary[] = [];
  for (const [uri, diags] of vscode.languages.getDiagnostics()) {
    const capped = diags.slice(0, MAX_DIAGS_PER_FILE);
    for (const d of capped) {
      all.push(toSummary(uri, d));
      if (all.length >= MAX_TOTAL_DIAGS) return all;
    }
  }
  return all;
}
