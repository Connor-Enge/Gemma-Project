import * as fs from 'fs/promises';
import * as path from 'path';
import type { ToolDefinition } from '../toolRegistry';
import { resolveWithinWorkspace } from './paths';

interface WriteFileArgs {
  path: string;
  content: string;
}

function parseArgs(args: unknown): WriteFileArgs {
  if (!args || typeof args !== 'object') {
    throw new Error('writeFile: args must be an object with "path" and "content"');
  }
  const a = args as Record<string, unknown>;
  if (typeof a.path !== 'string' || !a.path) {
    throw new Error('writeFile: "path" is required and must be a string');
  }
  if (typeof a.content !== 'string') {
    throw new Error('writeFile: "content" is required and must be a string');
  }
  return { path: a.path, content: a.content };
}

export const writeFileTool: ToolDefinition = {
  name: 'writeFile',
  description: 'Write a UTF-8 text file to the workspace. Creates parent directories as needed. Overwrites existing files.',
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Path relative to the workspace root.' },
      content: { type: 'string', description: 'File contents.' }
    },
    required: ['path', 'content']
  },
  provider: 'core',
  requiresApproval: true,
  async handler(args, ctx) {
    const { path: rel, content } = parseArgs(args);
    const abs = resolveWithinWorkspace(ctx.workspaceRoot, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
    return {
      content: `Wrote ${Buffer.byteLength(content, 'utf8')} bytes to ${rel}`,
      isError: false,
      artifactPaths: [rel]
    };
  }
};
