// Marketplace-style skill install flow. Vertical C week 8.
//
// The install target is always a user-scoped directory:
//   <homeDir>/.config/gemma-agent/skills/<domain>/<skill-name>/
// This keeps user-installed skills out of the repo and out of the shipped
// + vendored catalogs where they can't be accidentally committed.
//
// Install always goes through the security auditor; a FAIL status blocks
// the install and leaves no files written. Install is reversible via
// uninstallSkill().

import * as fs from 'fs/promises';
import * as path from 'path';

import { parseSkill } from './frontmatter';
import { auditSkill, type AuditReport } from './security';

export type InstallOutcome =
  | { status: 'installed'; installedPath: string; audit: AuditReport }
  | { status: 'blocked'; reason: string; audit?: AuditReport }
  | { status: 'conflict'; existingPath: string; reason: string };

export interface InstallOptions {
  /** Absolute path to the source directory containing SKILL.md. */
  source: string;
  /** User skills root (e.g. `~/.config/gemma-agent/skills`). */
  userRoot: string;
  /** Absolute path to `python/security/auditor.py`. */
  auditorPath: string;
  /** Python executable for the auditor. */
  pythonPath?: string;
  /** Override the default domain detection (optional). */
  domain?: string;
  /** Replace an existing install of the same skill. Default false. */
  overwrite?: boolean;
}

export async function installSkill(opts: InstallOptions): Promise<InstallOutcome> {
  // 1. Validate source.
  const src = path.resolve(opts.source);
  const skillMd = path.join(src, 'SKILL.md');
  let skillSource: string;
  try {
    skillSource = await fs.readFile(skillMd, 'utf8');
  } catch (e) {
    return { status: 'blocked', reason: `source has no SKILL.md: ${(e as Error).message}` };
  }

  const parsed = parseSkill(skillSource);
  if (!parsed.frontmatter || parsed.errors.length > 0) {
    return {
      status: 'blocked',
      reason: `frontmatter invalid: ${parsed.errors.join('; ')}`
    };
  }
  const name = parsed.frontmatter.name;
  const domain = opts.domain ?? inferDomain(src) ?? 'misc';

  // 2. Compute destination; handle conflicts.
  const dest = path.join(opts.userRoot, domain, name);
  const destExists = await exists(dest);
  if (destExists && !opts.overwrite) {
    return {
      status: 'conflict',
      existingPath: dest,
      reason: `skill "${name}" already installed at ${dest}; pass overwrite:true to replace`
    };
  }

  // 3. Stage to a temp dir, audit, then atomically swap. If anything
  // fails, no files exist at the destination.
  const staging = `${dest}.stage-${Date.now()}`;
  await copyDir(src, staging);
  const audit = await auditSkill({
    target: staging,
    auditorPath: opts.auditorPath,
    pythonPath: opts.pythonPath
  });
  if (audit.status !== 'PASS') {
    await removeDir(staging);
    await removeEmptyParent(path.dirname(staging), opts.userRoot);
    return {
      status: 'blocked',
      reason: `security auditor failed: ${audit.findings.map(f => f.reason).join('; ')}`,
      audit
    };
  }

  // 4. Swap.
  if (destExists) await removeDir(dest);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.rename(staging, dest);

  return { status: 'installed', installedPath: dest, audit };
}

export async function uninstallSkill(args: {
  userRoot: string;
  name: string;
  domain?: string;
}): Promise<{ status: 'removed' | 'not-found'; removedPath?: string }> {
  const candidates: string[] = [];
  if (args.domain) {
    candidates.push(path.join(args.userRoot, args.domain, args.name));
  } else {
    // Scan user root for a match.
    try {
      for (const d of await fs.readdir(args.userRoot, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        candidates.push(path.join(args.userRoot, d.name, args.name));
      }
    } catch { /* no user root yet */ }
  }
  for (const c of candidates) {
    if (await exists(c)) {
      await removeDir(c);
      return { status: 'removed', removedPath: c };
    }
  }
  return { status: 'not-found' };
}

// ---------------- helpers ----------------

function inferDomain(src: string): string | null {
  // src = <...>/<domain>/<skill-name>; grab the penultimate dir if it's
  // not a known repo root marker.
  const parent = path.basename(path.dirname(src));
  if (!parent || parent === 'skills' || parent === 'vendored-skills' || parent === '.') {
    return null;
  }
  return parent;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}

async function copyDir(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  for (const entry of await fs.readdir(src, { withFileTypes: true, encoding: 'utf8' })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(s, d);
    } else if (entry.isFile()) {
      await fs.copyFile(s, d);
    }
    // skip symlinks, devices, etc. — don't propagate into user space
  }
}

async function removeDir(p: string): Promise<void> {
  await fs.rm(p, { recursive: true, force: true });
}

async function removeEmptyParent(dir: string, stopAt: string): Promise<void> {
  // Walk up, removing empty dirs, stopping at userRoot.
  const stop = path.resolve(stopAt);
  let cur = path.resolve(dir);
  while (cur !== stop && cur.startsWith(stop + path.sep)) {
    try {
      const entries = await fs.readdir(cur);
      if (entries.length > 0) return;
      await fs.rmdir(cur);
    } catch {
      return;
    }
    cur = path.dirname(cur);
  }
}
