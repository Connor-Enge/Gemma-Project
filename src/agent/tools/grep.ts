// grep tool — recursive regex search.
// Pure Node (no ripgrep dep); respects standard ignore dirs + a per-file size cap.

import * as fs from 'fs/promises';
import * as path from 'path';
import type { ToolDefinition } from '../toolRegistry';
import { resolveWithinWorkspace } from './paths';
import { coerceArgs } from '../aliases';

interface GrepArgs {
  pattern: string;
  path: string;
  caseInsensitive: boolean;
  maxResults: number;
}

const DEFAULT_IGNORE = new Set([
  'node_modules', '.git', 'out', 'out-test', 'dist', '.venv', '__pycache__',
  '.agent', 'vendored-skills', '.svn', '.hg'
]);
const MAX_FILE_BYTES = 2 * 1024 * 1024; // skip blobs >2 MiB
const DEFAULT_MAX_RESULTS = 200;

function parseArgs(args: unknown): GrepArgs {
  if (typeof args === 'string') {
    if (!args) throw new Error('grep: "pattern" is required');
    return { pattern: args, path: '.', caseInsensitive: false, maxResults: DEFAULT_MAX_RESULTS };
  }
  const coerced = coerceArgs('grep', args);
  if (!coerced || typeof coerced !== 'object' || Array.isArray(coerced)) {
    throw new Error('grep: args must be an object with a "pattern" field');
  }
  const a = coerced as Record<string, unknown>;
  if (typeof a.pattern !== 'string' || !a.pattern) {
    throw new Error('grep: "pattern" is required');
  }
  return {
    pattern: a.pattern,
    path: typeof a.path === 'string' && a.path ? a.path : '.',
    caseInsensitive: a.caseInsensitive === true,
    maxResults: typeof a.maxResults === 'number' && a.maxResults > 0 ? Math.min(a.maxResults, 2000) : DEFAULT_MAX_RESULTS
  };
}

export async function* walk(dir: string, workspaceRoot: string): AsyncIterable<string> {
  let entries: import('fs').Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (DEFAULT_IGNORE.has(entry.name)) continue;
    if (entry.name.startsWith('.') && entry.name !== '.gitignore') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(full, workspaceRoot);
    } else if (entry.isFile()) {
      yield full;
    }
  }
}

export async function grepFiles(
  workspaceRoot: string,
  relStart: string,
  re: RegExp,
  maxResults: number
): Promise<string[]> {
  const start = resolveWithinWorkspace(workspaceRoot, relStart);
  const results: string[] = [];
  for await (const file of walk(start, workspaceRoot)) {
    if (results.length >= maxResults) break;
    let stat: import('fs').Stats;
    try {
      stat = await fs.stat(file);
    } catch { continue; }
    if (stat.size > MAX_FILE_BYTES) continue;
    let content: string;
    try {
      content = await fs.readFile(file, 'utf8');
    } catch { continue; }
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (results.length >= maxResults) break;
      re.lastIndex = 0;
      if (re.test(lines[i])) {
        const rel = path.relative(workspaceRoot, file).replace(/\\/g, '/');
        results.push(`${rel}:${i + 1}: ${lines[i]}`);
      }
    }
  }
  return results;
}

export const grepTool: ToolDefinition = {
  name: 'grep',
  description: 'Recursively search for a regex pattern across files under a workspace directory. Returns file:line: matched-line, capped at maxResults (default 200). Skips node_modules, .git, out, etc.',
  schema: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Regex pattern (JS syntax).' },
      path: { type: 'string', description: 'Directory to search under. Defaults to workspace root.' },
      caseInsensitive: { type: 'boolean', description: 'Defaults to false.' },
      maxResults: { type: 'number', description: 'Default 200, max 2000.' }
    },
    required: ['pattern']
  },
  provider: 'core',
  requiresApproval: false,
  async handler(args, ctx) {
    const parsed = parseArgs(args);
    let re: RegExp;
    try {
      re = new RegExp(parsed.pattern, parsed.caseInsensitive ? 'i' : '');
    } catch (e) {
      return { content: `Invalid regex: ${(e as Error).message}`, isError: true };
    }
    const matches = await grepFiles(ctx.workspaceRoot, parsed.path, re, parsed.maxResults);
    if (matches.length === 0) {
      return { content: `No matches for /${parsed.pattern}/${parsed.caseInsensitive ? 'i' : ''} in ${parsed.path}`, isError: false };
    }
    const header = `${matches.length} match${matches.length === 1 ? '' : 'es'} for /${parsed.pattern}/${parsed.caseInsensitive ? 'i' : ''}:`;
    return { content: [header, ...matches].join('\n'), isError: false };
  }
};
