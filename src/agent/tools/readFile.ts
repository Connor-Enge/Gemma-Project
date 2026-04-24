import * as fs from 'fs/promises';
import type { ToolDefinition } from '../toolRegistry';
import { resolveWithinWorkspace } from './paths';
import { coerceArgs } from '../aliases';

// Integration §2.3 note: readFile intentionally does NOT cache contents — each
// call reads the file fresh. That means there's nothing to invalidate from B's
// workspace file watcher. If a future perf pass adds a cache, subscribe via
// editor/fileWatcher::createWorkspaceFileWatcher and invalidate on onDidChangeFile.

interface ReadFileArgs {
  path: string;
}

function parseArgs(args: unknown): ReadFileArgs {
  const coerced = coerceArgs('readFile', args);
  if (!coerced || typeof coerced !== 'object' || Array.isArray(coerced)) {
    throw new Error('readFile: args must be an object with a "path" field');
  }
  const p = (coerced as Record<string, unknown>).path;
  if (typeof p !== 'string' || !p) {
    throw new Error('readFile: "path" is required and must be a string');
  }
  return { path: p };
}

export const readFileTool: ToolDefinition = {
  name: 'readFile',
  description: 'Read a UTF-8 text file from the workspace. Returns file contents.',
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Path relative to the workspace root.' }
    },
    required: ['path']
  },
  provider: 'core',
  requiresApproval: false,
  async handler(args, ctx) {
    const { path: rel } = parseArgs(args);
    const abs = resolveWithinWorkspace(ctx.workspaceRoot, rel);
    const content = await fs.readFile(abs, 'utf8');
    return { content, isError: false };
  }
};
