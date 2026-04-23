// Curator — TS entry point for the curation pipeline. Spawns the Python
// transformer (`scripts/curate-for-gemma.py`), captures its JSON report,
// and hands it back to callers.
//
// Called from:
//   - `npm run curate-skills` (dev-time batch run)
//   - the marketplace install flow (week 8) for per-skill installs
//
// Keeps lifecycle simple: fire-and-forget subprocess, buffered output,
// parsed on exit. For large batches the stdout is still bounded (the
// report is a summary, not the skill contents).

import { spawn } from 'child_process';
import * as path from 'path';

export interface CurateOptions {
  /** Absolute path to the upstream checkout (a local clone of the source repo). */
  upstream: string;
  /** Where to write curated skills. Defaults to `<repoRoot>/vendored-skills`. */
  out: string;
  /** Upstream git SHA/tag to stamp in `source:` frontmatter. */
  pin: string;
  /** Limit to first N skills (0 = all). */
  limit?: number;
  /** Only these skill names (comma-separated). */
  only?: string[];
  /** Don't write any files — dry-run. */
  dryRun?: boolean;
  /** Absolute path to `scripts/curate-for-gemma.py`. */
  scriptPath: string;
  /** Python executable. Falls back to system python3. */
  pythonPath?: string;
}

export interface CurateReport {
  count: number;
  dryRun: boolean;
  skills: CuratedSkillReport[];
}

export interface CuratedSkillReport {
  name: string;
  domain: string;
  linesBefore: number;
  linesAfter: number;
  renamed: string[];
  dropped: string[];
  references: string[];
  warnings: string[];
}

export async function curate(opts: CurateOptions): Promise<CurateReport> {
  const python = opts.pythonPath || (process.platform === 'win32' ? 'python' : 'python3');
  const args = [
    opts.scriptPath,
    '--upstream', opts.upstream,
    '--out', opts.out,
    '--pin', opts.pin
  ];
  if (opts.limit && opts.limit > 0) args.push('--limit', String(opts.limit));
  if (opts.only && opts.only.length > 0) args.push('--only', opts.only.join(','));
  if (opts.dryRun) args.push('--dry-run');

  return new Promise((resolve, reject) => {
    const child = spawn(python, args, {
      cwd: path.dirname(opts.scriptPath),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c: string) => { stdout += c; });
    child.stderr.on('data', (c: string) => { stderr += c; });
    child.on('error', reject);
    child.on('exit', code => {
      if (code !== 0) {
        reject(new Error(`curate script exited ${code}\nstderr:\n${stderr}`));
        return;
      }
      try {
        const raw = JSON.parse(stdout);
        // Rename snake_case → camelCase at the boundary; Python emits one,
        // TypeScript consumers want the other.
        const report: CurateReport = {
          count: raw.count,
          dryRun: raw.dry_run,
          skills: (raw.skills || []).map((s: Record<string, unknown>) => ({
            name: s.name as string,
            domain: s.domain as string,
            linesBefore: s.lines_before as number,
            linesAfter: s.lines_after as number,
            renamed: (s.renamed as string[]) ?? [],
            dropped: (s.dropped as string[]) ?? [],
            references: (s.references as string[]) ?? [],
            warnings: (s.warnings as string[]) ?? []
          }))
        };
        resolve(report);
      } catch (e) {
        reject(new Error(`curate script stdout was not JSON: ${(e as Error).message}\n${stdout.slice(0, 500)}`));
      }
    });
  });
}
