// activateSkill — Vertical A, Week 6.
//
// Agent-callable tool that activates a skill by name. Delegates to Vertical C's
// activator for actual registration; updates A's grammar coordinator when the
// skill ships a grammar.gbnf so the next model call is constrained to the
// skill's preferred output format.

import * as fs from 'fs/promises';
import type { ToolDefinition } from '../toolRegistry';
import { defaultGrammarCoordinator } from '../grammar';
import { findSkillById } from '../../skills/registry';
import { activateSkill as activatorActivate, deactivateSkill as activatorDeactivate, listActive } from '../../skills/activator';

interface ActivateSkillArgs {
  name: string;
  reason?: string;
}

function parseArgs(args: unknown): ActivateSkillArgs {
  if (!args || typeof args !== 'object') {
    throw new Error('activateSkill: args must be an object with a "name" field');
  }
  const a = args as Record<string, unknown>;
  if (typeof a.name !== 'string' || !a.name) {
    throw new Error('activateSkill: "name" is required and must be a string');
  }
  return {
    name: a.name,
    reason: typeof a.reason === 'string' ? a.reason : undefined
  };
}

export const activateSkillTool: ToolDefinition = {
  name: 'activateSkill',
  description: 'Activate a skill by its frontmatter name. Registers its bundled tools (if any) and swaps the GBNF grammar to the skill\'s preferred one (if any).',
  schema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'The skill\'s id (frontmatter.name).' },
      reason: { type: 'string', description: 'Short rationale for the activation — surfaced in the UI and trajectory log.' }
    },
    required: ['name']
  },
  provider: 'core',
  requiresApproval: false,
  async handler(args, ctx) {
    const { name, reason } = parseArgs(args);
    const record = findSkillById(name);
    if (!record) {
      return {
        content: `No skill found with id "${name}". Known skills can be listed with the router or via the skills settings.`,
        isError: true
      };
    }

    const handle = await activatorActivate(record, {
      emitEvent: ctx.emitEvent
    }, { reason: reason || 'agent request' });

    // Hot-swap the grammar if the skill ships one. Non-fatal if the file
    // cannot be read — the agent will continue with the previous grammar.
    if (handle.grammarPath) {
      try {
        const body = await fs.readFile(handle.grammarPath, 'utf8');
        defaultGrammarCoordinator.setActive({
          grammar: body,
          source: 'skill'
        });
      } catch (e) {
        return {
          content: `Activated skill "${name}" (${handle.registeredToolNames.length} tools registered), but grammar file "${handle.grammarPath}" failed to load: ${(e as Error).message}`,
          isError: false,
          artifactPaths: []
        };
      }
    }

    const parts: string[] = [`Activated skill "${name}".`];
    if (handle.registeredToolNames.length) {
      parts.push(`Registered tools: ${handle.registeredToolNames.join(', ')}.`);
    }
    if (handle.grammarPath) parts.push('Grammar swapped to skill-specific GBNF.');
    return { content: parts.join(' '), isError: false };
  }
};

// ─── Companion helpers for callers (chatView cancellation, tests) ─────

export function deactivateAllSkills(emit: (e: import('../../types').OutMsg) => void): void {
  for (const a of listActive()) {
    activatorDeactivate(a.id, { emitEvent: emit });
  }
  defaultGrammarCoordinator.clear();
}
