// Skill activator — registers a skill's bundled tools with Vertical A's
// ToolRegistry, emits skillActivation/skillDeactivation events, and
// un-registers on deactivation so tool scoping is crisp.
//
// Authors of a skill optionally ship `tools.ts` (or `tools.js`) in the
// skill directory exporting either:
//   export const tools: ToolDefinition[];         // static
//   export function getSkillTools(...): ToolDefinition[];  // dynamic
//
// If neither is present, the skill is "prose-only" — the model reads
// SKILL.md and the core tool set remains available.

import * as path from 'path';
import {
  registerTool,
  unregisterTool,
  type ToolDefinition
} from '../agent/toolRegistry';
import type { OutMsg } from '../types';
import type { SkillRecord } from './loader';

export interface ActivationContext {
  emitEvent: (event: OutMsg) => void;
  /** If provided, tools are registered with name `<skillId>/<toolName>`. */
  namespaceTools?: boolean;
}

export interface ActiveSkill {
  id: string;
  record: SkillRecord;
  registeredToolNames: string[];
  grammarPath: string | null;
}

const active = new Map<string, ActiveSkill>();

/**
 * Activate a skill. Registers its tools (if any), emits skillActivation,
 * returns a handle the caller can pass to deactivate().
 *
 * Safe to call twice for the same skill — second call is a no-op and
 * returns the existing handle.
 */
export async function activateSkill(
  record: SkillRecord,
  ctx: ActivationContext,
  opts: { reason: string }
): Promise<ActiveSkill> {
  const existing = active.get(record.id);
  if (existing) return existing;

  const registeredToolNames: string[] = [];
  if (record.hasToolsModule) {
    const tools = await loadSkillTools(record);
    for (const t of tools) {
      const name = ctx.namespaceTools ? `${record.id}/${t.name}` : t.name;
      try {
        registerTool({ ...t, name, provider: 'skill' });
        registeredToolNames.push(name);
      } catch (e) {
        // Registration failure must not leave the registry half-loaded.
        for (const n of registeredToolNames) unregisterTool(n);
        throw e;
      }
    }
  }

  const handle: ActiveSkill = {
    id: record.id,
    record,
    registeredToolNames,
    grammarPath: record.grammarPath
  };
  active.set(record.id, handle);
  ctx.emitEvent({
    type: 'skillActivation',
    name: record.id,
    source: record.origin,
    reason: opts.reason
  });
  return handle;
}

/** Deactivate a skill. Idempotent. */
export function deactivateSkill(skillId: string, ctx: ActivationContext): void {
  const handle = active.get(skillId);
  if (!handle) return;
  for (const name of handle.registeredToolNames) {
    unregisterTool(name);
  }
  active.delete(skillId);
  ctx.emitEvent({ type: 'skillDeactivation', name: skillId });
}

/** List currently active skills. Caller should not mutate the returned map. */
export function listActive(): readonly ActiveSkill[] {
  return [...active.values()];
}

/** Test hook — forcefully clear active skills without emitting events. */
export function _resetForTests(): void {
  for (const h of active.values()) {
    for (const n of h.registeredToolNames) unregisterTool(n);
  }
  active.clear();
}

// ---------------- internals ----------------

async function loadSkillTools(record: SkillRecord): Promise<ToolDefinition[]> {
  // Prefer a compiled .js sibling (ships with the extension output) and
  // fall back to .ts for dev-time. Dynamic `require` is intentional —
  // we do not want the TS compiler to bundle every skill's tools module.
  const tsPath = path.join(record.dir, 'tools.ts');
  const jsPath = path.join(record.dir, 'tools.js');

  let mod: unknown;
  try {
    mod = await dynamicImport(jsPath);
  } catch {
    mod = await dynamicImport(tsPath);
  }
  return extractTools(mod, record.id);
}

async function dynamicImport(p: string): Promise<unknown> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(p);
}

function extractTools(mod: unknown, skillId: string): ToolDefinition[] {
  if (!mod || typeof mod !== 'object') {
    throw new Error(`${skillId}: tools module did not export an object`);
  }
  const m = mod as Record<string, unknown>;
  if (Array.isArray(m.tools)) {
    return m.tools as ToolDefinition[];
  }
  if (typeof m.getSkillTools === 'function') {
    const result = (m.getSkillTools as () => unknown)();
    if (Array.isArray(result)) return result as ToolDefinition[];
  }
  throw new Error(`${skillId}: tools module must export "tools: ToolDefinition[]" or "getSkillTools(): ToolDefinition[]"`);
}
