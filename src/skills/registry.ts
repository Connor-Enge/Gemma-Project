// Loaded-skill registry — the bridge from C's loader to A's activateSkill tool.
//
// C calls `setLoadedSkills(skills)` after loadSkills(). A's activateSkill tool
// queries via `findSkillById(id)`. Keeping this separate from activator.ts keeps
// the activator concerned only with tool registration lifecycle.

import type { SkillRecord } from './loader';

let loaded: readonly SkillRecord[] = [];

export function setLoadedSkills(skills: readonly SkillRecord[]): void {
  loaded = skills;
}

export function getLoadedSkills(): readonly SkillRecord[] {
  return loaded;
}

export function findSkillById(id: string): SkillRecord | null {
  return loaded.find(s => s.id === id) ?? null;
}

/** Test-only hook. */
export function _resetForTests(): void {
  loaded = [];
}
