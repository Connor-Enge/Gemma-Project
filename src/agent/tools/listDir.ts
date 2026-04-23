import * as fs from 'fs/promises';
import type { ToolDefinition } from '../toolRegistry';
import { resolveWithinWorkspace } from './paths';

interface ListDirArgs {
  path: string;
}

function parseArgs(args: unknown): ListDirArgs {
  if (!args || typeof args !== 'object') {
    throw new Error('listDir: args must be an object with a "path" field');
  }
  const p = (args as Record<string, unknown>).path;
  if (typeof p !== 'string') {
    throw new Error('listDir: "path" is required and must be a string');
  }
  return { path: p || '.' };
}

export const listDirTool: ToolDefinition = {
  name: 'listDir',
  description: 'List the contents of a directory within the workspace. Returns names, one per line, with a trailing "/" for subdirectories.',
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Directory path relative to the workspace root. Defaults to the root itself.' }
    },
    required: ['path']
  },
  provider: 'core',
  requiresApproval: false,
  async handler(args, ctx) {
    const { path: rel } = parseArgs(args);
    const abs = resolveWithinWorkspace(ctx.workspaceRoot, rel);
    const entries = await fs.readdir(abs, { withFileTypes: true });
    const lines = entries
      .map(e => (e.isDirectory() ? `${e.name}/` : e.name))
      .sort();
    return { content: lines.join('\n'), isError: false };
  }
};
