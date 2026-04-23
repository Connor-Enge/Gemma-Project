// Vertical B — pure formatter for DiagnosticSummary.
// Split from diagnosticsReader so unit tests don't need to load the vscode
// module. No vscode imports allowed in this file.

export interface DiagnosticSummary {
  path: string;
  severity: 'error' | 'warning' | 'information' | 'hint';
  line: number;
  column: number;
  source: string;
  code: string;
  message: string;
}

export function formatForAgent(summaries: DiagnosticSummary[], capChars = 4_000): string {
  if (!summaries.length) return 'No diagnostics reported.';
  const byFile = new Map<string, DiagnosticSummary[]>();
  for (const s of summaries) {
    const list = byFile.get(s.path) ?? [];
    list.push(s);
    byFile.set(s.path, list);
  }
  const lines: string[] = [];
  for (const [file, diags] of byFile) {
    lines.push(`=== ${file} (${diags.length}) ===`);
    for (const d of diags) {
      const sev = d.severity.toUpperCase().padEnd(7);
      const loc = `${d.line}:${d.column}`.padEnd(8);
      const src = d.source ? `[${d.source}${d.code ? ` ${d.code}` : ''}]` : '';
      lines.push(`  ${sev} ${loc} ${src} ${d.message}`);
    }
  }
  let out = lines.join('\n');
  if (out.length > capChars) {
    out = out.slice(0, capChars) + `\n… [truncated at ${capChars} chars — use readWorkspaceDiagnostics programmatically for the full set]`;
  }
  return out;
}
