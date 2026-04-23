// Contract §2 — Tool Registry (C registers, A dispatches).
// See contracts.md §2. In-memory registry backed by a module-level Map.
// Dispatch enforces TOOL_RESULT_MAX_CHARS and wraps handler throws into error results.

import type { OutMsg } from '../types';

export type JSONSchema = Record<string, unknown>;

export interface ToolDefinition {
  name: string;
  description: string;
  schema: JSONSchema;
  handler: (args: unknown, ctx: ToolContext) => Promise<ToolResult>;
  provider: 'core' | 'skill' | 'extension';
  requiresApproval: boolean;
  allowedInModes?: ('code' | 'assistant')[];
}

export interface ToolContext {
  sessionId: string;
  workspaceRoot: string;
  signal: AbortSignal;
  emitEvent: (event: OutMsg) => void;
}

export interface ToolResult {
  content: string;
  isError: boolean;
  artifactPaths?: string[];
}

export const TOOL_RESULT_MAX_CHARS = 8_000;

const tools = new Map<string, ToolDefinition>();

export function registerTool(def: ToolDefinition): void {
  if (!def.name) {
    throw new Error('registerTool: name is required');
  }
  if (tools.has(def.name)) {
    throw new Error(`registerTool: "${def.name}" is already registered`);
  }
  tools.set(def.name, def);
}

export function unregisterTool(name: string): void {
  tools.delete(name);
}

export function getTool(name: string): ToolDefinition | undefined {
  return tools.get(name);
}

export function listTools(): ToolDefinition[] {
  return Array.from(tools.values());
}

export async function dispatch(
  name: string,
  args: unknown,
  ctx: ToolContext
): Promise<ToolResult> {
  const tool = tools.get(name);
  if (!tool) {
    return { content: `Unknown tool: ${name}`, isError: true };
  }
  if (ctx.signal.aborted) {
    return { content: `Aborted before dispatching "${name}"`, isError: true };
  }

  let result: ToolResult;
  try {
    result = await tool.handler(args, ctx);
  } catch (e) {
    const err = e as Error;
    return { content: `Tool "${name}" threw: ${err.message || String(err)}`, isError: true };
  }

  if (result.content.length > TOOL_RESULT_MAX_CHARS) {
    const kept = result.content.slice(0, TOOL_RESULT_MAX_CHARS);
    const dropped = result.content.length - TOOL_RESULT_MAX_CHARS;
    return {
      ...result,
      content: `${kept}\n\n[...truncated — ${dropped} chars dropped at ${TOOL_RESULT_MAX_CHARS} cap]`
    };
  }
  return result;
}

// Test-only: clear the registry between test cases.
export function _resetForTests(): void {
  tools.clear();
}
