// TS wrapper around python/security/auditor.py — the blocking security gate
// for skill installs. Every shipped, vendored, or user-installed skill passes
// through this before loading. Fail-closed by design.
//
// Runs as a one-shot subprocess per audit; the auditor is stdlib-only Python
// so no venv setup is strictly required (falls back to system python).

import { spawn } from 'child_process';
import * as path from 'path';

export type Severity = 'low' | 'medium' | 'high';

export interface AuditFinding {
  category: string;
  severity: Severity;
  reason: string;
  where: string;
}

export interface AuditReport {
  path: string;
  status: 'PASS' | 'FAIL';
  findings: AuditFinding[];
}

export interface AuditOptions {
  /** Absolute path to the skill directory (or SKILL.md file). */
  target: string;
  /** Absolute path to python/security/auditor.py. */
  auditorPath: string;
  /** Python executable. Default: platform-appropriate python3 on PATH. */
  pythonPath?: string;
  /** Milliseconds before we give up and fail-closed. Default 10 s. */
  timeoutMs?: number;
}

export async function auditSkill(opts: AuditOptions): Promise<AuditReport> {
  const python = opts.pythonPath || (process.platform === 'win32' ? 'python' : 'python3');
  const timeout = opts.timeoutMs ?? 10_000;

  return new Promise(resolve => {
    const child = spawn(python, [opts.auditorPath, opts.target, '--json'], {
      cwd: path.dirname(opts.auditorPath),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c: string) => { stdout += c; });
    child.stderr.on('data', (c: string) => { stderr += c; });

    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already dead */ }
      resolve(failClosed(opts.target, `auditor timed out after ${timeout}ms`));
    }, timeout);

    child.on('error', err => {
      clearTimeout(timer);
      resolve(failClosed(opts.target, `spawn error: ${err.message}`));
    });

    child.on('exit', () => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(stdout);
        resolve({
          path: parsed.path,
          status: parsed.status === 'PASS' ? 'PASS' : 'FAIL',
          findings: parsed.findings ?? []
        });
      } catch (e) {
        resolve(failClosed(
          opts.target,
          `auditor stdout not JSON: ${(e as Error).message}; stderr=${stderr.slice(0, 200)}`
        ));
      }
    });
  });
}

function failClosed(target: string, reason: string): AuditReport {
  return {
    path: target,
    status: 'FAIL',
    findings: [{ category: 'io', severity: 'high', reason, where: target }]
  };
}

/**
 * Batch-audit every skill in a directory (the loader's conflict-free list).
 * Returns aggregate pass/fail + per-skill reports.
 */
export async function auditMany(
  targets: readonly string[],
  common: Omit<AuditOptions, 'target'>
): Promise<{ pass: AuditReport[]; fail: AuditReport[] }> {
  const pass: AuditReport[] = [];
  const fail: AuditReport[] = [];
  for (const target of targets) {
    const r = await auditSkill({ ...common, target });
    (r.status === 'PASS' ? pass : fail).push(r);
  }
  return { pass, fail };
}
