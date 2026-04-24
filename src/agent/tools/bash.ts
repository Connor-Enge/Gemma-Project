import { spawn } from 'child_process';
import type { ToolDefinition, ToolContext, ToolResult } from '../toolRegistry';
import { coerceArgs } from '../aliases';

interface BashArgs {
  command: string;
  cwd?: string;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

function parseArgs(args: unknown): BashArgs {
  // Allow bare-string args (`"npm test"`) — common shape from small models.
  if (typeof args === 'string') {
    if (!args) throw new Error('bash: "command" is required and must be a non-empty string');
    return { command: args, timeoutMs: DEFAULT_TIMEOUT_MS };
  }
  const coerced = coerceArgs('bash', args);
  if (!coerced || typeof coerced !== 'object' || Array.isArray(coerced)) {
    throw new Error('bash: args must be an object with a "command" field');
  }
  const a = coerced as Record<string, unknown>;
  // Some models pass `command` as an array of argv tokens — join them.
  let command: string;
  if (Array.isArray(a.command)) command = a.command.map(x => String(x)).join(' ');
  else if (typeof a.command === 'string') command = a.command;
  else throw new Error('bash: "command" is required and must be a non-empty string');
  if (!command) throw new Error('bash: "command" is required and must be a non-empty string');
  return {
    command,
    cwd: typeof a.cwd === 'string' ? a.cwd : undefined,
    timeoutMs: typeof a.timeoutMs === 'number' && a.timeoutMs > 0 ? a.timeoutMs : DEFAULT_TIMEOUT_MS
  };
}

function shellFor(platform: NodeJS.Platform): { cmd: string; flag: string } {
  if (platform === 'win32') return { cmd: process.env.ComSpec || 'cmd.exe', flag: '/c' };
  return { cmd: '/bin/sh', flag: '-c' };
}

export async function runBash(args: BashArgs, ctx: ToolContext): Promise<ToolResult> {
  const { command, cwd, timeoutMs } = args;
  const { cmd, flag } = shellFor(process.platform);
  const cwdResolved = cwd || ctx.workspaceRoot;

  return await new Promise<ToolResult>(resolve => {
    const child = spawn(cmd, [flag, command], { cwd: cwdResolved });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const settle = (result: ToolResult) => {
      if (settled) return;
      settled = true;
      ctx.signal.removeEventListener('abort', onAbort);
      clearTimeout(timer);
      resolve(result);
    };

    const onAbort = () => {
      try { child.kill('SIGTERM'); } catch { /* already exited */ }
      settle({ content: `Command cancelled: ${command}`, isError: true });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch { /* already exited */ }
    }, timeoutMs || DEFAULT_TIMEOUT_MS);

    ctx.signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (d: Buffer) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
    child.on('error', err => {
      settle({ content: `bash spawn failed: ${err.message}`, isError: true });
    });
    child.on('close', (code, signal) => {
      const parts: string[] = [];
      if (stdout) parts.push(`stdout:\n${stdout}`);
      if (stderr) parts.push(`stderr:\n${stderr}`);
      parts.push(`exit: code=${code} signal=${signal || 'none'}${timedOut ? ' (timed out)' : ''}`);
      settle({
        content: parts.join('\n\n'),
        isError: timedOut || (code !== 0 && code !== null)
      });
    });
  });
}

export const bashTool: ToolDefinition = {
  name: 'bash',
  description: 'Run a shell command in the workspace. Uses /bin/sh on unix and cmd.exe on Windows. 30s default timeout.',
  schema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'The shell command to run.' },
      cwd: { type: 'string', description: 'Working directory. Defaults to workspace root.' },
      timeoutMs: { type: 'number', description: 'Timeout in milliseconds. Defaults to 30000.' }
    },
    required: ['command']
  },
  provider: 'core',
  requiresApproval: true,
  async handler(args, ctx) {
    const parsed = parseArgs(args);
    return runBash(parsed, ctx);
  }
};
