// Skill loader — discovers SKILL.md files from shipped/user/project directories,
// parses frontmatter, and exposes indexed metadata. Vertical C week 2.
//
// A skill is a directory with a SKILL.md at its root. Optional siblings:
//   - grammar.gbnf        (per-skill GBNF; wired by A when skill is active)
//   - references/**       (Level-3 loaded on demand by the agent)
//   - scripts/**          (executed by the agent's bash tool, not read as prose)
//   - tools.ts            (TS module exporting `getSkillTools(): ToolDefinition[]`)
//
// The loader never imports tools.ts — that's done by the activator, lazy, only
// when the skill is selected. Loader stays side-effect free so it can run in
// any host.

import * as fs from 'fs/promises';
import * as path from 'path';
import { parseSkill, type SkillFrontmatter } from './frontmatter';

export interface SkillRecord {
  /** Stable id = frontmatter.name. */
  id: string;
  /** Absolute path to the skill directory. */
  dir: string;
  /** Path to SKILL.md relative to the workspace. */
  skillFile: string;
  /** Which root this came from — drives install/conflict rules. */
  origin: SkillOrigin;
  /** Parsed frontmatter. */
  frontmatter: SkillFrontmatter;
  /** Raw markdown body (post-frontmatter). Cached in memory. */
  body: string;
  /** Absolute path to grammar.gbnf if present, else null. */
  grammarPath: string | null;
  /** True if tools.ts sits alongside SKILL.md. */
  hasToolsModule: boolean;
}

export type SkillOrigin = 'shipped' | 'vendored' | 'user' | 'project';

export interface LoadResult {
  skills: SkillRecord[];
  errors: LoadError[];
}

export interface LoadError {
  /** Where the offending skill dir sits. */
  dir: string;
  /** Human-readable message. */
  message: string;
}

export interface LoaderRoots {
  /** First-party skills shipped in the extension. */
  shipped: string;
  /** Curated third-party skills. Optional. */
  vendored?: string;
  /** Per-user customizations. Optional (e.g. ~/.config/gemma-agent/skills). */
  user?: string;
  /** Project-local skills. Optional (e.g. .agent/skills under workspace root). */
  project?: string;
}

export interface DomainIndex {
  domain: string;
  skills: SkillRecord[];
}

const ORIGIN_ORDER: SkillOrigin[] = ['shipped', 'vendored', 'user', 'project'];

/**
 * Walk every configured root, parse every SKILL.md, return a flat list of
 * records plus a parallel list of discovery/parse errors. The loader never
 * throws — a malformed skill becomes a LoadError and the rest keep loading.
 *
 * Conflicts: if two skills share `frontmatter.name`, the later-in-ORIGIN_ORDER
 * wins (project > user > vendored > shipped). Losing entries become errors.
 */
export async function loadSkills(roots: LoaderRoots): Promise<LoadResult> {
  const skills: SkillRecord[] = [];
  const errors: LoadError[] = [];

  for (const origin of ORIGIN_ORDER) {
    const root = rootForOrigin(roots, origin);
    if (!root) continue;
    const exists = await dirExists(root);
    if (!exists) continue;

    for (const dir of await findSkillDirs(root)) {
      const rec = await loadOne(dir, origin, errors);
      if (rec) skills.push(rec);
    }
  }

  return resolveConflicts(skills, errors);
}

/** Group loaded skills by domain. Unknown-domain skills land in `null`. */
export function indexByDomain(skills: SkillRecord[]): DomainIndex[] {
  const byDomain = new Map<string, SkillRecord[]>();
  for (const s of skills) {
    const d = domainOf(s) ?? '__unknown__';
    const list = byDomain.get(d) ?? [];
    list.push(s);
    byDomain.set(d, list);
  }
  return [...byDomain.entries()]
    .map(([domain, entries]) => ({ domain, skills: entries }))
    .sort((a, b) => a.domain.localeCompare(b.domain));
}

/**
 * Extract the domain for a skill. Convention: the SKILL.md sits in
 * `<root>/<domain>/<skill-name>/SKILL.md`. If the skill sits at
 * `<root>/<skill-name>/SKILL.md` (no domain), returns null.
 */
export function domainOf(skill: SkillRecord): string | null {
  // dir = <root>/<domain>/<skill-name> OR <root>/<skill-name>
  const parent = path.basename(path.dirname(skill.dir));
  const grand = path.basename(path.dirname(path.dirname(skill.dir)));
  // Heuristic: if grand is the root (shipped/vendored/user/project roots),
  // parent is the domain. If parent is the root, there's no domain.
  if (isRootName(parent) || isRootName(grand)) {
    return isRootName(parent) ? null : parent;
  }
  // Otherwise assume directory layout: <anything>/<domain>/<skill>/SKILL.md
  return parent;
}

function isRootName(name: string): boolean {
  return name === 'skills' || name === 'vendored-skills' || name === '.agent';
}

function rootForOrigin(roots: LoaderRoots, origin: SkillOrigin): string | undefined {
  switch (origin) {
    case 'shipped': return roots.shipped;
    case 'vendored': return roots.vendored;
    case 'user': return roots.user;
    case 'project': return roots.project;
  }
}

async function dirExists(p: string): Promise<boolean> {
  try {
    const st = await fs.stat(p);
    return st.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Walk root looking for SKILL.md files, up to a bounded depth.
 * Depth cap = 3 (root/domain/skill/SKILL.md). Hidden dirs (starting with '.')
 * are skipped except for `.agent` itself (handled by the caller passing it in).
 */
async function findSkillDirs(root: string, depth = 0): Promise<string[]> {
  if (depth > 3) return [];
  const out: string[] = [];
  let entries: import('fs').Dirent[];
  try {
    entries = await fs.readdir(root, { withFileTypes: true, encoding: 'utf8' });
  } catch {
    return [];
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (e.name.startsWith('.')) continue;
    if (e.name === 'node_modules' || e.name === 'references' || e.name === 'scripts') continue;
    const child = path.join(root, e.name);
    const skillMd = path.join(child, 'SKILL.md');
    try {
      const st = await fs.stat(skillMd);
      if (st.isFile()) {
        out.push(child);
        continue; // don't descend into a skill dir
      }
    } catch {
      // no SKILL.md here; keep walking
    }
    const nested = await findSkillDirs(child, depth + 1);
    out.push(...nested);
  }
  return out;
}

async function loadOne(
  dir: string,
  origin: SkillOrigin,
  errors: LoadError[]
): Promise<SkillRecord | null> {
  const skillFile = path.join(dir, 'SKILL.md');
  let source: string;
  try {
    source = await fs.readFile(skillFile, 'utf8');
  } catch (e) {
    errors.push({ dir, message: `cannot read SKILL.md: ${(e as Error).message}` });
    return null;
  }

  const { frontmatter, body, errors: parseErrors } = parseSkill(source);
  if (parseErrors.length > 0 || !frontmatter) {
    errors.push({ dir, message: `frontmatter errors: ${parseErrors.join('; ')}` });
    return null;
  }

  const grammarPath = frontmatter.grammar ? path.join(dir, frontmatter.grammar) : null;
  if (grammarPath && !(await fileExists(grammarPath))) {
    errors.push({ dir, message: `grammar file missing: ${frontmatter.grammar}` });
    return null;
  }

  const hasToolsModule = await fileExists(path.join(dir, 'tools.ts'))
    || await fileExists(path.join(dir, 'tools.js'));

  return {
    id: frontmatter.name,
    dir,
    skillFile,
    origin,
    frontmatter,
    body,
    grammarPath,
    hasToolsModule
  };
}

async function fileExists(p: string): Promise<boolean> {
  try {
    const st = await fs.stat(p);
    return st.isFile();
  } catch {
    return false;
  }
}

function resolveConflicts(skills: SkillRecord[], errors: LoadError[]): LoadResult {
  const winners = new Map<string, SkillRecord>();
  for (const s of skills) {
    const prev = winners.get(s.id);
    if (!prev) {
      winners.set(s.id, s);
      continue;
    }
    // Later-iterated origin always wins (ORIGIN_ORDER drives iteration).
    if (ORIGIN_ORDER.indexOf(s.origin) > ORIGIN_ORDER.indexOf(prev.origin)) {
      errors.push({
        dir: prev.dir,
        message: `shadowed by ${s.origin} skill "${s.id}" at ${s.dir}`
      });
      winners.set(s.id, s);
    } else {
      errors.push({
        dir: s.dir,
        message: `duplicate skill name "${s.id}"; already provided by ${prev.origin}`
      });
    }
  }
  return { skills: [...winners.values()], errors };
}

/** Convenience: default roots resolved against a repo root + optional home dir. */
export function defaultRoots(opts: {
  repoRoot: string;
  homeDir?: string;
  workspaceRoot?: string;
}): LoaderRoots {
  return {
    shipped: path.join(opts.repoRoot, 'skills'),
    vendored: path.join(opts.repoRoot, 'vendored-skills'),
    user: opts.homeDir
      ? path.join(opts.homeDir, '.config', 'gemma-agent', 'skills')
      : undefined,
    project: opts.workspaceRoot
      ? path.join(opts.workspaceRoot, '.agent', 'skills')
      : undefined
  };
}
