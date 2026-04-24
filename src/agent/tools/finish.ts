import type { ToolDefinition } from '../toolRegistry';
import { coerceArgs } from '../aliases';

interface FinishArgs {
  summary?: string;
}

function parseArgs(args: unknown): FinishArgs {
  if (args === undefined || args === null) return {};
  if (typeof args === 'string') return { summary: args };
  if (typeof args !== 'object') {
    throw new Error('finish: args must be an object or omitted');
  }
  const coerced = coerceArgs('finish', args);
  const a = (coerced ?? {}) as Record<string, unknown>;
  return {
    summary: typeof a.summary === 'string' ? a.summary : undefined
  };
}

export const finishTool: ToolDefinition = {
  name: 'finish',
  description: 'Signal that the current turn is complete. The agent loop exits after this tool is called.',
  schema: {
    type: 'object',
    properties: {
      summary: { type: 'string', description: 'Optional one-line summary shown to the user.' }
    }
  },
  provider: 'core',
  requiresApproval: false,
  async handler(args, ctx) {
    const { summary } = parseArgs(args);
    ctx.emitEvent({ type: 'phaseEnd', name: 'turn', failed: false });
    return {
      content: summary ? `Finished: ${summary}` : 'Finished.',
      isError: false
    };
  }
};
