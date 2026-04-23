// SKILL.md frontmatter schema — Anthropic minimal spec + Gemma extensions.
// See §22.2 of gemma-coding-agent-research-v2-implementations.md.
// Vertical C week 1 deliverable.

export type SkillPriority = 'low' | 'medium' | 'high';
export type SkillMode = 'code' | 'assistant';

export interface SkillFrontmatter {
  // Anthropic minimal spec
  name: string;
  description: string;
  disableModelInvocation?: boolean;

  // Gemma extensions (§22.2)
  allowedTools: string[];
  grammar?: string;
  triggerPhrases: string[];
  priority: SkillPriority;
  fineTuneTag?: string;
  modeRestrictions: SkillMode[];
  source: string;
}

export interface ParseResult {
  frontmatter: SkillFrontmatter | null;
  body: string;
  errors: string[];
}

const VALID_PRIORITIES: readonly SkillPriority[] = ['low', 'medium', 'high'];
const VALID_MODES: readonly SkillMode[] = ['code', 'assistant'];

// Accepted frontmatter key aliases. Frontmatter is authored YAML-style
// (kebab-case per Anthropic's convention); our TS shape is camelCase.
const KEY_ALIASES: Record<string, keyof SkillFrontmatter> = {
  'name': 'name',
  'description': 'description',
  'disable-model-invocation': 'disableModelInvocation',
  'allowed-tools': 'allowedTools',
  'grammar': 'grammar',
  'trigger-phrases': 'triggerPhrases',
  'priority': 'priority',
  'fine-tune-tag': 'fineTuneTag',
  'mode-restrictions': 'modeRestrictions',
  'source': 'source'
};

const DELIMITER = '---';

/**
 * Parse a SKILL.md source string. Returns the typed frontmatter, the markdown
 * body, and an errors list. The body is always returned (even on frontmatter
 * failure) so callers can still display it. A non-empty `errors` array means
 * the skill should not be loaded.
 *
 * Supported YAML subset (sufficient for every frontmatter we ship):
 *   - `key: string`
 *   - `key: "quoted string"`  (double or single quotes)
 *   - `key: true | false`
 *   - `key: [a, b, "c d"]`    (inline arrays)
 *   - `# comment` lines
 * Block arrays (`- item`) are intentionally not supported. Keep frontmatter tight.
 */
export function parseSkill(source: string): ParseResult {
  const errors: string[] = [];
  const normalized = source.replace(/^﻿/, '').replace(/\r\n/g, '\n');

  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/m.exec(normalized);
  if (!match) {
    errors.push('missing frontmatter delimiters (expected --- ... ---)');
    return { frontmatter: null, body: normalized, errors };
  }

  const [, block, body] = match;
  const raw = parseYamlSubset(block, errors);
  if (errors.length > 0) {
    return { frontmatter: null, body, errors };
  }

  const fm = coerceFrontmatter(raw, errors);
  return { frontmatter: errors.length === 0 ? fm : null, body, errors };
}

/** Validate an already-constructed frontmatter object. Returns errors. */
export function validateFrontmatter(fm: unknown): string[] {
  const errors: string[] = [];
  if (!fm || typeof fm !== 'object') {
    errors.push('frontmatter is not an object');
    return errors;
  }
  const v = fm as Record<string, unknown>;

  requireString(v, 'name', errors);
  requireString(v, 'description', errors);
  requireStringArray(v, 'allowedTools', errors);
  requireStringArray(v, 'triggerPhrases', errors);
  requireEnum(v, 'priority', VALID_PRIORITIES, errors);
  requireStringArray(v, 'modeRestrictions', errors);
  for (const m of (v.modeRestrictions as unknown[]) ?? []) {
    if (!VALID_MODES.includes(m as SkillMode)) {
      errors.push(`modeRestrictions: "${String(m)}" is not one of ${VALID_MODES.join(', ')}`);
    }
  }
  requireString(v, 'source', errors);

  if (v.grammar !== undefined && typeof v.grammar !== 'string') {
    errors.push('grammar must be a string');
  }
  if (v.fineTuneTag !== undefined && typeof v.fineTuneTag !== 'string') {
    errors.push('fineTuneTag must be a string');
  }
  if (v.disableModelInvocation !== undefined && typeof v.disableModelInvocation !== 'boolean') {
    errors.push('disableModelInvocation must be a boolean');
  }

  if (typeof v.name === 'string' && !/^[a-z0-9][a-z0-9-]*$/i.test(v.name)) {
    errors.push('name must be alphanumeric with dashes (e.g. "rag-architect")');
  }
  return errors;
}

// ---------------- internal helpers ----------------

type RawValue = string | boolean | string[];
type RawFrontmatter = Record<string, RawValue>;

function parseYamlSubset(block: string, errors: string[]): RawFrontmatter {
  const out: RawFrontmatter = {};
  const lines = block.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) {
      errors.push(`line ${i + 1}: expected "key: value"`);
      continue;
    }
    const key = line.slice(0, colonIdx).trim();
    if (!key) {
      errors.push(`line ${i + 1}: empty key`);
      continue;
    }
    const raw = stripTrailingComment(line.slice(colonIdx + 1)).trim();
    out[key] = parseScalarOrArray(raw, i + 1, errors);
  }
  return out;
}

function stripTrailingComment(s: string): string {
  // Strip `  # ...` outside of quoted strings. Our subset only allows unquoted
  // or fully-quoted values; comments can only appear as whitespace-prefixed `#`.
  let inQuote: '"' | "'" | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuote) {
      if (c === inQuote) inQuote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      inQuote = c;
      continue;
    }
    if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) {
      return s.slice(0, i);
    }
  }
  return s;
}

function parseScalarOrArray(raw: string, lineNo: number, errors: string[]): RawValue {
  if (raw === '') return '';
  if (raw === 'true') return true;
  if (raw === 'false') return false;

  if (raw.startsWith('[') && raw.endsWith(']')) {
    const inner = raw.slice(1, -1).trim();
    if (inner === '') return [];
    const items: string[] = [];
    let buf = '';
    let inQuote: '"' | "'" | null = null;
    for (let i = 0; i < inner.length; i++) {
      const c = inner[i];
      if (inQuote) {
        if (c === inQuote) inQuote = null;
        else buf += c;
        continue;
      }
      if (c === '"' || c === "'") { inQuote = c; continue; }
      if (c === ',') { items.push(buf.trim()); buf = ''; continue; }
      buf += c;
    }
    if (buf.trim() !== '' || items.length > 0) items.push(buf.trim());
    return items.filter(s => s.length > 0);
  }

  // Quoted string
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    return raw.slice(1, -1);
  }

  // Unquoted scalar — forbid leading/trailing whitespace artifacts only; the
  // rest of the string (including colons) is accepted as-is.
  if (raw.includes('[') || raw.includes(']')) {
    errors.push(`line ${lineNo}: unbalanced brackets in value`);
    return '';
  }
  return raw;
}

function coerceFrontmatter(raw: RawFrontmatter, errors: string[]): SkillFrontmatter {
  const out: Record<string, unknown> = {
    allowedTools: [],
    triggerPhrases: [],
    priority: 'medium',
    modeRestrictions: [],
    source: 'custom'
  };

  for (const [key, value] of Object.entries(raw)) {
    const mapped = KEY_ALIASES[key];
    if (!mapped) {
      errors.push(`unknown frontmatter key "${key}"`);
      continue;
    }
    out[mapped] = value;
  }

  const validationErrors = validateFrontmatter(out);
  errors.push(...validationErrors);
  return out as unknown as SkillFrontmatter;
}

function requireString(v: Record<string, unknown>, key: string, errors: string[]): void {
  if (typeof v[key] !== 'string' || (v[key] as string).length === 0) {
    errors.push(`${key} is required (non-empty string)`);
  }
}

function requireStringArray(v: Record<string, unknown>, key: string, errors: string[]): void {
  if (!Array.isArray(v[key])) {
    errors.push(`${key} must be an array`);
    return;
  }
  for (const item of v[key] as unknown[]) {
    if (typeof item !== 'string') {
      errors.push(`${key} must contain only strings`);
      return;
    }
  }
}

function requireEnum<T extends string>(
  v: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  errors: string[]
): void {
  if (!allowed.includes(v[key] as T)) {
    errors.push(`${key} must be one of: ${allowed.join(', ')}`);
  }
}
