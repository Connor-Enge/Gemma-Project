import * as fs from 'fs/promises';
import * as path from 'path';
import type { ToolDefinition } from '../toolRegistry';
import { resolveWithinWorkspace } from './paths';
import { coerceArgs } from '../aliases';

interface WriteFileArgs {
  path: string;
  content: string;
}

function parseArgs(args: unknown): WriteFileArgs {
  // Coerce common aliases (file_path, text, body, …) to canonical keys before
  // validating. Idempotent — safe to call even when the agent loop already
  // coerced. Number/boolean content is stringified on the way through.
  const coerced = coerceArgs('writeFile', args);
  if (!coerced || typeof coerced !== 'object' || Array.isArray(coerced)) {
    throw new Error('writeFile: args must be an object with "path" and "content"');
  }
  const a = coerced as Record<string, unknown>;
  if (typeof a.path !== 'string' || !a.path) {
    throw new Error('writeFile: "path" is required and must be a string');
  }
  let content: string;
  if (typeof a.content === 'string') content = a.content;
  else if (typeof a.content === 'number' || typeof a.content === 'boolean') content = String(a.content);
  else if (a.content == null) throw new Error('writeFile: "content" is required and must be a string');
  else content = JSON.stringify(a.content);
  return { path: a.path, content };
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
