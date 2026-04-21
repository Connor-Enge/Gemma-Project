import * as vscode from 'vscode';

/**
 * Persistent Output-channel logger.
 *
 * Unlike the chat panel, this channel survives webview crashes. Every error
 * path in the extension host should mirror here so the user can open
 * "View → Output → Gemma Coder" and see what went wrong even if the chat is
 * empty / frozen.
 */
export interface Logger {
  info(msg: string, ...data: unknown[]): void;
  warn(msg: string, ...data: unknown[]): void;
  error(msg: string, ...data: unknown[]): void;
  show(): void;
  /** Session ID → appears as the first token on every line, useful for correlating with chat. */
  child(tag: string): Logger;
}

let singleton: Logger | null = null;

export function initLogger(): Logger {
  if (singleton) return singleton;
  const channel = vscode.window.createOutputChannel('Gemma Coder');
  singleton = buildLogger(channel, '');
  return singleton;
}

export function getLogger(): Logger {
  if (!singleton) return initLogger();
  return singleton;
}

function buildLogger(channel: vscode.OutputChannel, tag: string): Logger {
  const prefix = tag ? `[${tag}] ` : '';
  const write = (level: string, msg: string, data: unknown[]) => {
    const t = new Date().toISOString().slice(11, 23);
    const dataStr = data.length ? ' ' + data.map(serialize).join(' ') : '';
    channel.appendLine(`${t} ${level} ${prefix}${msg}${dataStr}`);
  };
  return {
    info: (msg, ...data) => write('INFO ', msg, data),
    warn: (msg, ...data) => write('WARN ', msg, data),
    error: (msg, ...data) => write('ERROR', msg, data),
    show: () => channel.show(true),
    child: t => buildLogger(channel, tag ? `${tag}/${t}` : t)
  };
}

function serialize(x: unknown): string {
  if (x instanceof Error) {
    return `${x.message}${x.stack ? '\n' + x.stack : ''}`;
  }
  if (typeof x === 'string') return x;
  try {
    return JSON.stringify(x, null, 2);
  } catch {
    return String(x);
  }
}
