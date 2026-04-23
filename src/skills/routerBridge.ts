// Router bridge — manages the Python subprocess that hosts FunctionGemma-270M.
// JSON-RPC over stdio. See docs/router.md for the architectural rationale.
//
// Lifecycle:
//   - Lazy-started on first call() (keeps extension activation fast).
//   - Restarted on crash, bounded to 3 attempts in 60 s; past that it goes
//     permanently "unavailable" and route() falls back to rule-based.
//   - Killed on dispose(). Orphans reaped on next start via pidfile.
//
// The bridge never throws to callers on subprocess issues — it resolves with
// a typed error so router.ts can decide whether to fall back to its
// rule-based path or surface the error.

import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export type Logger = {
  info: (msg: string, ...data: unknown[]) => void;
  warn: (msg: string, ...data: unknown[]) => void;
  error: (msg: string, ...data: unknown[]) => void;
};

export interface RouterBridgeConfig {
  /** Absolute path to the python directory (contains requirements.txt). */
  pythonDir: string;
  /** Absolute path to the python venv's python. If absent, use system python. */
  venvPython?: string;
  /** Logger from the host. */
  logger?: Logger;
  /** Request timeout per call. Default: 3000 ms. */
  requestTimeoutMs?: number;
  /** Max start attempts within startCooldownMs before going unavailable. */
  maxStartAttempts?: number;
  startCooldownMs?: number;
}

export interface BridgeCallOk<T> { ok: true; result: T; }
export interface BridgeCallErr { ok: false; code: string; message: string; }
export type BridgeCall<T> = BridgeCallOk<T> | BridgeCallErr;

type PendingRequest = {
  resolve: (v: BridgeCall<unknown>) => void;
  timer: ReturnType<typeof setTimeout>;
};

const DEFAULT_TIMEOUT = 3_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_COOLDOWN = 60_000;

export class RouterBridge {
  private child: ChildProcess | null = null;
  private buf = '';
  private seq = 0;
  private pending = new Map<string, PendingRequest>();
  private attempts: number[] = [];
  private unavailable = false;
  private disposed = false;
  private startPromise: Promise<void> | null = null;

  constructor(private readonly cfg: RouterBridgeConfig) {}

  /** Send a request. Never throws — returns typed error instead. */
  async call<T>(method: string, params: Record<string, unknown> = {}): Promise<BridgeCall<T>> {
    if (this.disposed) {
      return { ok: false, code: 'disposed', message: 'bridge disposed' };
    }
    if (this.unavailable) {
      return { ok: false, code: 'unavailable', message: 'router subprocess permanently unavailable' };
    }
    const started = await this.ensureStarted();
    if (!started.ok) return started as BridgeCall<T>;

    const id = String(++this.seq);
    const payload = JSON.stringify({ id, method, params }) + '\n';
    const timeout = this.cfg.requestTimeoutMs ?? DEFAULT_TIMEOUT;

    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, code: 'timeout', message: `no reply in ${timeout}ms` });
      }, timeout);
      this.pending.set(id, { resolve: resolve as (v: BridgeCall<unknown>) => void, timer });
      try {
        this.child!.stdin!.write(payload);
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({ ok: false, code: 'stdin', message: (e as Error).message });
      }
    });
  }

  /** True if the subprocess is running and accepting requests. */
  isAlive(): boolean {
    return !!this.child && !this.child.killed;
  }

  /** True if the bridge has given up (max restart attempts exceeded). */
  isPermanentlyUnavailable(): boolean {
    return this.unavailable;
  }

  dispose(): void {
    this.disposed = true;
    for (const { resolve, timer } of this.pending.values()) {
      clearTimeout(timer);
      resolve({ ok: false, code: 'disposed', message: 'bridge disposed' });
    }
    this.pending.clear();
    this.killChild();
  }

  // ---------------- internals ----------------

  private async ensureStarted(): Promise<BridgeCall<void>> {
    if (this.isAlive()) return { ok: true, result: undefined };
    if (this.startPromise) {
      await this.startPromise;
      return this.isAlive()
        ? { ok: true, result: undefined }
        : { ok: false, code: 'start-pending-failed', message: 'could not start router' };
    }
    this.startPromise = this.spawnChild();
    try {
      await this.startPromise;
    } finally {
      this.startPromise = null;
    }
    return this.isAlive()
      ? { ok: true, result: undefined }
      : { ok: false, code: 'start-failed', message: 'subprocess exited before becoming ready' };
  }

  private async spawnChild(): Promise<void> {
    if (!this.shouldAttemptStart()) {
      this.unavailable = true;
      this.log('error', `router: exhausted ${DEFAULT_MAX_ATTEMPTS} start attempts — going unavailable`);
      return;
    }

    this.attempts.push(Date.now());
    const python = this.cfg.venvPython ?? process.platform === 'win32' ? 'python' : 'python3';
    const pythonPath = this.cfg.venvPython ?? python;

    this.log('info', `router: spawning ${pythonPath} -m router.server (cwd=${this.cfg.pythonDir})`);
    const child = spawn(pythonPath, ['-m', 'router.server'], {
      cwd: this.cfg.pythonDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
    });

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.onStdout(chunk));
    child.stderr?.on('data', (chunk: string) => this.log('info', `[router-stderr] ${String(chunk).trim()}`));
    child.on('exit', (code, signal) => this.onExit(code, signal));
    child.on('error', err => this.log('error', `router: spawn error: ${err.message}`));

    this.child = child;
    this.buf = '';
    this.writePidfile(child.pid);

    // Give the subprocess a moment to fail-fast (missing module, etc.)
    // before we consider it "alive enough" for the first request.
    await new Promise<void>(r => setTimeout(r, 50));
  }

  private shouldAttemptStart(): boolean {
    const max = this.cfg.maxStartAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const cooldown = this.cfg.startCooldownMs ?? DEFAULT_COOLDOWN;
    const cutoff = Date.now() - cooldown;
    this.attempts = this.attempts.filter(t => t >= cutoff);
    return this.attempts.length < max;
  }

  private onStdout(chunk: string): void {
    this.buf += chunk;
    let idx: number;
    while ((idx = this.buf.indexOf('\n')) !== -1) {
      const line = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + 1);
      const trimmed = line.trim();
      if (!trimmed) continue;
      this.handleLine(trimmed);
    }
  }

  private handleLine(line: string): void {
    let msg: { id?: string; result?: unknown; error?: { code: string; message: string } };
    try {
      msg = JSON.parse(line);
    } catch (e) {
      this.log('warn', `router: non-JSON stdout: ${line.slice(0, 200)}`);
      return;
    }
    const id = msg.id;
    if (!id) return;
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (msg.error) {
      pending.resolve({ ok: false, code: msg.error.code || 'remote', message: msg.error.message || 'remote error' });
    } else {
      pending.resolve({ ok: true, result: msg.result });
    }
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    this.log('warn', `router: subprocess exited (code=${code} signal=${signal})`);
    for (const { resolve, timer } of this.pending.values()) {
      clearTimeout(timer);
      resolve({ ok: false, code: 'subprocess-exit', message: `exit ${code ?? signal}` });
    }
    this.pending.clear();
    this.child = null;
    this.clearPidfile();
  }

  private killChild(): void {
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.kill(process.platform === 'win32' ? undefined : 'SIGTERM');
    } catch {
      /* already dead */
    }
    this.clearPidfile();
  }

  private pidfilePath(): string {
    return path.join(os.tmpdir(), `gemma-router-${path.basename(this.cfg.pythonDir)}.pid`);
  }

  private writePidfile(pid: number | undefined): void {
    if (!pid) return;
    try {
      fs.writeFileSync(this.pidfilePath(), String(pid), 'utf8');
    } catch {
      /* best-effort */
    }
  }

  private clearPidfile(): void {
    try {
      fs.unlinkSync(this.pidfilePath());
    } catch {
      /* no-op if absent */
    }
  }

  private log(level: 'info' | 'warn' | 'error', msg: string, ...data: unknown[]): void {
    const l = this.cfg.logger;
    if (!l) return;
    l[level](msg, ...data);
  }
}

// Module-level singleton so every caller in the extension host shares one
// subprocess. The extension sets the config once on activation.
let singleton: RouterBridge | null = null;

export function configureBridge(cfg: RouterBridgeConfig): void {
  if (singleton) singleton.dispose();
  singleton = new RouterBridge(cfg);
}

export function getBridge(): RouterBridge | null {
  return singleton;
}

export function disposeBridge(): void {
  if (!singleton) return;
  singleton.dispose();
  singleton = null;
}
