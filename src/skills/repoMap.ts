// Repo map — ranks workspace files by relevance to a query. Runs as a
// long-lived Python subprocess (python/repomap/server.py) so index state
// persists across calls. Vertical C week 6.
//
// Extension host uses repoMap to inject high-signal file paths into the
// agent's context when a skill activates. The agent runs readFile on the
// top-N paths before producing its plan.

import { spawn, type ChildProcess } from 'child_process';
import * as path from 'path';

export type Logger = {
  info: (msg: string, ...data: unknown[]) => void;
  warn: (msg: string, ...data: unknown[]) => void;
  error: (msg: string, ...data: unknown[]) => void;
};

export interface RepoMapConfig {
  pythonDir: string;
  pythonPath?: string;
  logger?: Logger;
  requestTimeoutMs?: number;
}

export interface MapRequest {
  workspaceRoot: string;
  query: string;
  budgetFiles?: number;
  include?: string[];
  excludeDirs?: string[];
}

export interface MapEntry {
  path: string;
  score: number;
  reasons: string[];
}

export interface MapResult {
  files: MapEntry[];
  truncated: boolean;
  error?: string;
}

type Pending = { resolve: (v: MapResult | null) => void; timer: ReturnType<typeof setTimeout> };

const DEFAULT_TIMEOUT = 5_000;
const DEFAULT_BUDGET = 10;

export class RepoMap {
  private child: ChildProcess | null = null;
  private buf = '';
  private seq = 0;
  private pending = new Map<string, Pending>();
  private disposed = false;

  constructor(private readonly cfg: RepoMapConfig) {}

  async map(req: MapRequest): Promise<MapResult | null> {
    if (this.disposed) return null;
    if (!this.child) await this.spawn();
    if (!this.child) return null;

    const id = String(++this.seq);
    const payload: Record<string, unknown> = {
      id,
      method: 'map',
      params: {
        workspaceRoot: req.workspaceRoot,
        query: req.query,
        budgetFiles: req.budgetFiles ?? DEFAULT_BUDGET,
        include: req.include,
        excludeDirs: req.excludeDirs
      }
    };
    return this.send(id, payload);
  }

  async invalidate(workspaceRoot: string): Promise<void> {
    if (!this.child) return;
    const id = String(++this.seq);
    await this.send(id, {
      id,
      method: 'invalidate',
      params: { workspaceRoot }
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const { resolve, timer } of this.pending.values()) {
      clearTimeout(timer);
      resolve(null);
    }
    this.pending.clear();
    if (this.child) {
      try { this.child.kill(); } catch { /* already */ }
      this.child = null;
    }
  }

  // ---------------- internals ----------------

  private async spawn(): Promise<void> {
    const python = this.cfg.pythonPath || (process.platform === 'win32' ? 'python' : 'python3');
    this.log('info', `repomap: spawning ${python} -m repomap.server`);
    try {
      this.child = spawn(python, ['-m', 'repomap.server'], {
        cwd: this.cfg.pythonDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
      });
    } catch (e) {
      this.log('error', `repomap spawn failed: ${(e as Error).message}`);
      this.child = null;
      return;
    }
    this.child.stdout?.setEncoding('utf8');
    this.child.stderr?.setEncoding('utf8');
    this.child.stdout?.on('data', (c: string) => this.onStdout(c));
    this.child.stderr?.on('data', (c: string) => this.log('info', `[repomap-stderr] ${c.trim()}`));
    this.child.on('exit', (code, signal) => this.onExit(code, signal));
    await new Promise<void>(r => setTimeout(r, 50));
  }

  private async send(id: string, payload: Record<string, unknown>): Promise<MapResult | null> {
    const timeout = this.cfg.requestTimeoutMs ?? DEFAULT_TIMEOUT;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(null);
      }, timeout);
      this.pending.set(id, { resolve, timer });
      try {
        this.child!.stdin!.write(JSON.stringify(payload) + '\n');
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(null);
      }
    });
  }

  private onStdout(chunk: string): void {
    this.buf += chunk;
    let idx: number;
    while ((idx = this.buf.indexOf('\n')) !== -1) {
      const line = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + 1);
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const msg = JSON.parse(trimmed) as {
          id: string;
          result?: MapResult;
          error?: { code: string; message: string };
        };
        const p = this.pending.get(msg.id);
        if (!p) continue;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        p.resolve(msg.error ? { files: [], truncated: false, error: msg.error.message } : (msg.result ?? null));
      } catch {
        this.log('warn', `repomap: non-JSON stdout: ${trimmed.slice(0, 200)}`);
      }
    }
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    this.log('warn', `repomap exited (code=${code} signal=${signal})`);
    for (const { resolve, timer } of this.pending.values()) {
      clearTimeout(timer);
      resolve(null);
    }
    this.pending.clear();
    this.child = null;
  }

  private log(level: 'info' | 'warn' | 'error', msg: string, ...data: unknown[]): void {
    this.cfg.logger?.[level](msg, ...data);
  }
}

// Module-level singleton.
let singleton: RepoMap | null = null;

export function configureRepoMap(cfg: RepoMapConfig): void {
  if (singleton) singleton.dispose();
  singleton = new RepoMap(cfg);
}

export function getRepoMap(): RepoMap | null {
  return singleton;
}

export function disposeRepoMap(): void {
  if (!singleton) return;
  singleton.dispose();
  singleton = null;
}

// ---------------- skill-activation integration ----------------

/**
 * Called when a skill activates — produces a short list of workspace files
 * relevant to the skill + current message, to inject into the agent's
 * context as readFile targets.
 *
 * Returns [] on any failure path (missing workspace, dead subprocess,
 * timeout) — repo-map is non-critical, never block activation on it.
 */
export async function contextForSkill(args: {
  workspaceRoot: string;
  message: string;
  skillId: string;
  budgetFiles?: number;
}): Promise<MapEntry[]> {
  const r = getRepoMap();
  if (!r) return [];
  const result = await r.map({
    workspaceRoot: args.workspaceRoot,
    query: `${args.skillId} ${args.message}`,
    budgetFiles: args.budgetFiles ?? 5
  });
  return result?.files ?? [];
}
