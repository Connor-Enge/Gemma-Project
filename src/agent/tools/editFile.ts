// editFile tool — Aider-style SEARCH/REPLACE cascade.
//
// Port of aider/coders/editblock_coder.py at a simplified level. The cascade
// below tries progressively more forgiving matches so that minor whitespace
// variance from the model doesn't break an otherwise-correct edit. Each stage
// returns the new file content on success; the first stage that succeeds wins.
//
// Stages (in order of preference):
//   1. Exact substring match.
//   2. Trailing-whitespace-normalized match.
//   3. Leading-indent-flexible match (reindents REPLACE to file's indent).
//   4. Line-by-line structural match on non-empty lines.
//   5. Empty SEARCH + existing file → append REPLACE.
//   6. Empty SEARCH + missing file → create with REPLACE.
//
// Per edit, we return a diagnostic describing which stage succeeded or why
// every stage failed. Successful edits are applied; failed ones are left for
// the model to retry.

import * as fs from 'fs/promises';
import * as path from 'path';
import type { ToolDefinition } from '../toolRegistry';
import { resolveWithinWorkspace } from './paths';
import { coerceArgs } from '../aliases';

interface Edit {
  search: string;
  replace: string;
}

interface EditFileArgs {
  path: string;
  edits: Edit[];
}

export interface EditOutcome {
  index: number;
  applied: boolean;
  stage: string | null;
  reason: string;
}

function parseArgs(args: unknown): EditFileArgs {
  const coerced = coerceArgs('editFile', args);
  if (!coerced || typeof coerced !== 'object' || Array.isArray(coerced)) {
    throw new Error('editFile: args must be an object');
  }
  const a = coerced as Record<string, unknown>;
  if (typeof a.path !== 'string' || !a.path) {
    throw new Error('editFile: "path" is required');
  }
  if (!Array.isArray(a.edits)) {
    throw new Error('editFile: "edits" must be an array of {search, replace} objects');
  }
  const edits: Edit[] = a.edits.map((e, i) => {
    if (!e || typeof e !== 'object') throw new Error(`editFile: edits[${i}] must be an object`);
    const r = e as Record<string, unknown>;
    if (typeof r.search !== 'string') throw new Error(`editFile: edits[${i}].search must be a string`);
    if (typeof r.replace !== 'string') throw new Error(`editFile: edits[${i}].replace must be a string`);
    return { search: r.search, replace: r.replace };
  });
  return { path: a.path, edits };
}

export async function applyEdits(absPath: string, edits: Edit[]): Promise<{
  finalContent: string;
  outcomes: EditOutcome[];
  existed: boolean;
}> {
  let current: string | null = null;
  let existed = false;
  try {
    current = await fs.readFile(absPath, 'utf8');
    existed = true;
  } catch {
    current = null;
    existed = false;
  }

  const outcomes: EditOutcome[] = [];
  let buf = current ?? '';

  edits.forEach((edit, i) => {
    if (edit.search === '') {
      if (!existed && outcomes.every(o => !o.applied)) {
        // Creation: first empty-search creates with REPLACE.
        buf = edit.replace;
        existed = true;
        outcomes.push({ index: i, applied: true, stage: 'create', reason: 'empty SEARCH on missing file' });
        return;
      }
      // Append to existing.
      buf = buf + (buf.endsWith('\n') || buf === '' ? '' : '\n') + edit.replace;
      outcomes.push({ index: i, applied: true, stage: 'append', reason: 'empty SEARCH on existing file' });
      return;
    }

    const res = cascadeReplace(buf, edit.search, edit.replace);
    if (res.ok) {
      buf = res.next;
      outcomes.push({ index: i, applied: true, stage: res.stage, reason: res.reason });
    } else {
      outcomes.push({ index: i, applied: false, stage: null, reason: res.reason });
    }
  });

  return { finalContent: buf, outcomes, existed };
}

interface CascadeOk {
  ok: true;
  next: string;
  stage: string;
  reason: string;
}
interface CascadeErr {
  ok: false;
  reason: string;
}
type CascadeResult = CascadeOk | CascadeErr;

function cascadeReplace(content: string, search: string, replace: string): CascadeResult {
  // Stage 1: exact match.
  if (content.includes(search)) {
    const before = content.indexOf(search);
    const after = before + search.length;
    return { ok: true, next: content.slice(0, before) + replace + content.slice(after), stage: 'exact', reason: 'exact substring match' };
  }

  // Stage 2: trailing-whitespace-normalized.
  {
    const normSearch = stripTrailingWs(search);
    const normContent = stripTrailingWs(content);
    if (normContent.includes(normSearch) && normSearch !== normContent) {
      const start = normContent.indexOf(normSearch);
      // Map back into original by matching line-starts.
      const origStart = mapNormIndexToOrig(content, normContent, start);
      const origEnd = mapNormIndexToOrig(content, normContent, start + normSearch.length);
      if (origStart >= 0 && origEnd > origStart) {
        return {
          ok: true,
          next: content.slice(0, origStart) + replace + content.slice(origEnd),
          stage: 'ws-normalized',
          reason: 'matched after trimming trailing whitespace per line'
        };
      }
    }
  }

  // Stage 3: leading-indent flexible. Dedent SEARCH and file, match, then reindent REPLACE.
  {
    const searchLines = search.split('\n');
    const common = commonLeadingIndent(searchLines.filter(l => l.length > 0));
    if (common > 0) {
      const dedented = searchLines.map(l => (l.startsWith(' '.repeat(common)) ? l.slice(common) : l)).join('\n');
      const idx = content.indexOf(dedented);
      if (idx >= 0) {
        const replaceLines = replace.split('\n');
        const reindented = replaceLines.map(l => (l ? ' '.repeat(common) + l : l)).join('\n');
        return {
          ok: true,
          next: content.slice(0, idx) + reindented + content.slice(idx + dedented.length),
          stage: 'indent-flex',
          reason: `matched after stripping ${common}-space leading indent from SEARCH`
        };
      }
    }
    // Try the other direction: file lines have more indent than SEARCH assumed.
    const firstContentLine = content.split('\n').find(l => search.split('\n')[0] && l.trimStart() === search.split('\n')[0].trimStart());
    if (firstContentLine) {
      const addIndent = firstContentLine.length - firstContentLine.trimStart().length;
      if (addIndent > 0) {
        const indented = search.split('\n').map(l => (l ? ' '.repeat(addIndent) + l : l)).join('\n');
        const idx = content.indexOf(indented);
        if (idx >= 0) {
          const replaceIndented = replace.split('\n').map(l => (l ? ' '.repeat(addIndent) + l : l)).join('\n');
          return {
            ok: true,
            next: content.slice(0, idx) + replaceIndented + content.slice(idx + indented.length),
            stage: 'indent-flex',
            reason: `matched after adding ${addIndent}-space leading indent to SEARCH`
          };
        }
      }
    }
  }

  // Stage 4: structural line match (ignores empty lines and per-line trailing whitespace).
  {
    const searchLines = search.split('\n').map(stripTrailingWs).filter(l => l !== '');
    const contentLines = content.split('\n');
    const strippedContentLines = contentLines.map(stripTrailingWs);
    if (searchLines.length > 0) {
      for (let i = 0; i + searchLines.length <= strippedContentLines.length; i++) {
        let match = true;
        for (let j = 0; j < searchLines.length; j++) {
          if (strippedContentLines[i + j].trim() !== searchLines[j].trim()) { match = false; break; }
        }
        if (match) {
          const before = contentLines.slice(0, i).join('\n');
          const after = contentLines.slice(i + searchLines.length).join('\n');
          const joinPrefix = before ? before + '\n' : '';
          const joinSuffix = after ? '\n' + after : '';
          return {
            ok: true,
            next: joinPrefix + replace + joinSuffix,
            stage: 'line-structural',
            reason: 'matched on trimmed non-empty lines'
          };
        }
      }
    }
  }

  return { ok: false, reason: 'SEARCH block not found (exact/ws-normalized/indent-flex/line-structural all failed)' };
}

function stripTrailingWs(s: string): string {
  return s.split('\n').map(l => l.replace(/[ \t]+$/g, '')).join('\n');
}

function commonLeadingIndent(lines: string[]): number {
  if (lines.length === 0) return 0;
  let min = Infinity;
  for (const l of lines) {
    const m = l.match(/^( *)/);
    const n = m ? m[1].length : 0;
    if (l.trim() !== '' && n < min) min = n;
  }
  return isFinite(min) ? min : 0;
}

function mapNormIndexToOrig(orig: string, norm: string, normIdx: number): number {
  // Walk through orig, counting characters that survive stripTrailingWs.
  let origPos = 0;
  let normPos = 0;
  const origLen = orig.length;
  while (origPos < origLen && normPos < normIdx) {
    const ch = orig.charCodeAt(origPos);
    if (ch === 0x20 || ch === 0x09) {
      // Is this trailing? peek to next newline/end.
      let q = origPos;
      while (q < origLen) {
        const c = orig.charCodeAt(q);
        if (c === 0x20 || c === 0x09) { q++; continue; }
        break;
      }
      if (q >= origLen || orig.charCodeAt(q) === 0x0A) {
        // Trailing whitespace run — skip in orig without advancing norm.
        origPos = q;
        continue;
      }
    }
    origPos++;
    normPos++;
  }
  return origPos;
}

export const editFileTool: ToolDefinition = {
  name: 'editFile',
  description: 'Apply SEARCH/REPLACE edits to a file. Each edit is a {search, replace} pair. Empty search creates (if missing) or appends (if present). Uses a fault-tolerant cascade so minor whitespace drift does not break edits.',
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path relative to workspace root.' },
      edits: {
        type: 'array',
        description: 'One or more {search, replace} pairs applied in order.',
        items: {
          type: 'object',
          properties: {
            search: { type: 'string' },
            replace: { type: 'string' }
          },
          required: ['search', 'replace']
        }
      }
    },
    required: ['path', 'edits']
  },
  provider: 'core',
  requiresApproval: true,
  async handler(args, ctx) {
    const { path: rel, edits } = parseArgs(args);
    const abs = resolveWithinWorkspace(ctx.workspaceRoot, rel);

    const { finalContent, outcomes, existed } = await applyEdits(abs, edits);

    const anyApplied = outcomes.some(o => o.applied);
    const allApplied = outcomes.every(o => o.applied);

    if (anyApplied) {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, finalContent, 'utf8');
    }

    const appliedCount = outcomes.filter(o => o.applied).length;
    const lines = [
      `${existed ? 'Edited' : 'Created'} ${rel}: ${appliedCount}/${outcomes.length} edits applied.`,
      ...outcomes.map(o =>
        o.applied
          ? `  [${o.index}] ✓ ${o.stage} — ${o.reason}`
          : `  [${o.index}] ✗ ${o.reason}`
      )
    ];

    return {
      content: lines.join('\n'),
      isError: !allApplied,
      artifactPaths: anyApplied ? [rel] : undefined
    };
  }
};
