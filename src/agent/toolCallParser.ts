// Text-based tool-call parser.
//
// Recognizes every common tool-call envelope a small local model emits:
//   1. <tool_call name="X">JSON</tool_call>            (canonical, prompt-engineered)
//   2. <tool_call name='X'>JSON</tool_call>            (single-quoted attribute)
//   3. <tool_call name=X>JSON</tool_call>              (unquoted attribute)
//   4. <tool_call name="X" arg1="...">prose</tool_call> (attribute-style args)
//   5. ```tool_call\n{...}\n```                        (markdown-fenced)
//   6. ```json\n{"name":"X","arguments":{...}}\n```    (markdown-fenced native shape)
//   7. {"name":"X","arguments":{...}} as a bare object (loose native shape)
//   8. <function_calls><invoke name="X"><parameter name="k">v</parameter>...</invoke></function_calls>
//      (Anthropic-style — small models trained on Claude transcripts emit this)
//
// JSON bodies pass through `repairJson` for tolerant parsing (single quotes,
// trailing commas, unescaped control chars, double-encoded payloads). Argument
// keys pass through `coerceArgs` for canonical naming (`file_path` → `path`).
//
// Failure mode: if every shape and repair stage fails, the body is wrapped in
// `{raw: body}` so the tool dispatcher can surface a helpful error to the model.

import { repairJson } from './jsonRepair';
import { coerceArgs, resolveToolName } from './aliases';

export interface ParsedCall {
  id: string;
  name: string;
  args: unknown;
  /** Raw body (between the open/close tags), useful for logging or recovery. */
  raw: string;
}

export interface ParseResult {
  calls: ParsedCall[];
  /** Prose with tool-call blocks stripped — used as the turn's final text when no calls. */
  plainText: string;
}

export interface ParseOptions {
  /** Optional registry probe used for tool-name alias resolution. When omitted,
   *  the raw model-emitted name is preserved verbatim. */
  isRegistered?: (name: string) => boolean;
  /** Prefix for synthesized call IDs (`${prefix}-N`). Default `call`. */
  idPrefix?: string;
}

interface RawHit {
  start: number;
  end: number; // exclusive
  name: string;
  body: string;
  attrArgs?: Record<string, unknown>;
}

export function parseToolCalls(text: string, idPrefixOrOpts: string | ParseOptions = 'call'): ParseResult {
  const opts: ParseOptions = typeof idPrefixOrOpts === 'string'
    ? { idPrefix: idPrefixOrOpts }
    : (idPrefixOrOpts ?? {});
  const idPrefix = opts.idPrefix ?? 'call';
  const isRegistered = opts.isRegistered ?? (() => false);

  if (!text) return { calls: [], plainText: '' };

  // Collect hits from every recognized envelope, then sort by position so we
  // can stitch the surrounding prose back into plainText in source order.
  const hits: RawHit[] = [
    ...findXmlToolCalls(text),
    ...findFencedToolCalls(text),
    ...findFunctionInvokeBlocks(text),
    ...findBareNativeObjects(text)
  ].sort((a, b) => a.start - b.start);

  // De-overlap: a fenced block may also appear as a bare object inside it.
  // Keep the earliest hit and drop anything that starts inside an earlier hit.
  const filtered: RawHit[] = [];
  let cursor = 0;
  for (const h of hits) {
    if (h.start < cursor) continue;
    filtered.push(h);
    cursor = h.end;
  }

  const calls: ParsedCall[] = [];
  let plain = '';
  let pos = 0;
  let idx = 0;
  for (const h of filtered) {
    plain += text.slice(pos, h.start);
    pos = h.end;
    const rawName = h.name?.trim() || '';
    const name = rawName ? resolveToolName(rawName, isRegistered) : rawName;
    const args = computeArgs(name, h.body, h.attrArgs);
    calls.push({
      id: `${idPrefix}-${++idx}`,
      name,
      args,
      raw: h.body
    });
  }
  plain += text.slice(pos);
  return { calls, plainText: plain };
}

function computeArgs(name: string, body: string, attrArgs: Record<string, unknown> | undefined): unknown {
  const trimmed = body?.trim() ?? '';
  const parsed = trimmed ? repairJson(trimmed) : {};

  // Detect a "fallback to raw" — repairJson returned undefined.
  const hasUsefulBody = parsed !== undefined && parsed !== null
    && (typeof parsed !== 'object' || Object.keys(parsed as object).length > 0 || Array.isArray(parsed));

  // Native shape unwrap: `{"name": "X", "arguments": {...}}` → just the args.
  let bodyArgs: unknown = parsed;
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    if ('name' in obj && (typeof obj.arguments === 'object' || typeof obj.parameters === 'object')) {
      bodyArgs = obj.arguments ?? obj.parameters;
    }
  }

  // Case A: body parsed cleanly into an object. Merge attrArgs UNDER body
  // (body wins on conflict; attrs fill in what body omits).
  if (bodyArgs && typeof bodyArgs === 'object' && !Array.isArray(bodyArgs)) {
    const merged = attrArgs
      ? { ...attrArgs, ...(bodyArgs as Record<string, unknown>) }
      : (bodyArgs as Record<string, unknown>);
    return coerceArgs(name, merged);
  }

  // Case B: body unparseable AND attrArgs present. Promote attrs to canonical
  // args; attach the raw body as the obvious unary content slot for the
  // tool — `writeFile` content, `bash` command, `finish` summary, `editFile`
  // (no body), `readFile`/`listDir`/`grep` (no body).
  if (attrArgs) {
    const merged: Record<string, unknown> = { ...attrArgs };
    if (trimmed) {
      const canonicalName = name.toLowerCase();
      if (!('content' in merged) && (canonicalName === 'writefile' || canonicalName === 'write_file' || name === 'writeFile')) {
        merged.content = body;
      } else if (!('command' in merged) && (canonicalName === 'bash' || canonicalName === 'shell' || canonicalName === 'exec')) {
        merged.command = trimmed;
      } else if (!('summary' in merged) && (canonicalName === 'finish' || canonicalName === 'done')) {
        merged.summary = trimmed;
      } else if (!hasUsefulBody) {
        // No obvious slot — preserve as raw so the tool error includes it.
        merged.raw = trimmed;
      }
    }
    return coerceArgs(name, merged);
  }

  // Case C: no attrs, no usable body — return {raw: body} so the dispatch
  // path can surface a useful error to the model.
  if (!hasUsefulBody) {
    return trimmed ? { raw: trimmed } : {};
  }

  // Case D: body parsed but isn't an object (e.g. an array). Pass through.
  return bodyArgs;
}

// ─── envelope finders ─────────────────────────────────────────────────

/** Match `<tool_call name="X" k1="v1" ...>BODY</tool_call>` with tolerant
 *  whitespace, attribute-quote variants, and an inner-fence-safe close-tag
 *  search. Body can contain anything except `</tool_call>`; we do NOT use a
 *  greedy regex so closing tags inside string literals don't trip us. */
function findXmlToolCalls(text: string): RawHit[] {
  const hits: RawHit[] = [];
  const openRe = /<tool_call\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(text)) !== null) {
    const openStart = m.index;
    const openEnd = m.index + m[0].length;
    const attrs = parseXmlAttrs(m[1]);
    const name = typeof attrs.name === 'string' ? attrs.name : '';
    delete attrs.name;
    const closeIdx = findClosingTag(text, openEnd);
    if (closeIdx < 0) {
      // Truncated — take everything to end-of-text as the body.
      hits.push({
        start: openStart,
        end: text.length,
        name,
        body: text.slice(openEnd),
        attrArgs: Object.keys(attrs).length ? attrs : undefined
      });
      openRe.lastIndex = text.length;
      continue;
    }
    hits.push({
      start: openStart,
      end: closeIdx + '</tool_call>'.length,
      name,
      body: text.slice(openEnd, closeIdx),
      attrArgs: Object.keys(attrs).length ? attrs : undefined
    });
    openRe.lastIndex = closeIdx + '</tool_call>'.length;
  }
  return hits;
}

/** Find the next `</tool_call>` outside of any quoted string. */
function findClosingTag(text: string, from: number): number {
  const tag = '</tool_call>';
  let inDouble = false;
  let inSingle = false;
  let esc = false;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (esc) { esc = false; continue; }
    if (ch === '\\' && (inDouble || inSingle)) { esc = true; continue; }
    if (inDouble) { if (ch === '"') inDouble = false; continue; }
    if (inSingle) { if (ch === "'") inSingle = false; continue; }
    if (ch === '"') { inDouble = true; continue; }
    // Don't treat single-quote as a string opener — it appears constantly in
    // English content (`it's`, `Player 1's Turn`). Only honor double-quoted
    // string literals (JSON's only string form) for tag-skipping.
    if (text.startsWith(tag, i)) return i;
  }
  return -1;
}

/** Parse XML attributes from the inside of an opening tag, e.g.
 *  ` name="writeFile" path='x.html'`. Tolerant of single, double, and
 *  unquoted values. */
function parseXmlAttrs(s: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const re = /([A-Za-z_][\w\-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    const k = m[1];
    const v = m[2] ?? m[3] ?? m[4] ?? '';
    out[k] = v;
  }
  return out;
}

/** Find ```tool_call`/```json`/```xml fenced blocks whose body looks like a
 *  tool-call shape (object with a `name` field, or contains a tool_call XML
 *  envelope). */
function findFencedToolCalls(text: string): RawHit[] {
  const hits: RawHit[] = [];
  const fenceRe = /```(tool_call|json|xml)?\s*\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = fenceRe.exec(text)) !== null) {
    const tag = (m[1] || '').toLowerCase();
    const body = m[2];
    const blockStart = m.index;
    const blockEnd = m.index + m[0].length;

    // Case A: fenced as `tool_call` — body is treated as the args / native
    // envelope directly.
    if (tag === 'tool_call') {
      const inner = stripInnerNativeWrapper(body);
      hits.push({ start: blockStart, end: blockEnd, name: inner.name, body: inner.body });
      continue;
    }

    // Case B: fenced JSON that LOOKS like a native call envelope.
    if (tag === 'json' || tag === '') {
      const repaired = repairJson(body);
      if (repaired && typeof repaired === 'object' && !Array.isArray(repaired)) {
        const r = repaired as Record<string, unknown>;
        if (typeof r.name === 'string' && (r.arguments !== undefined || r.parameters !== undefined || Object.keys(r).length === 1)) {
          hits.push({
            start: blockStart,
            end: blockEnd,
            name: r.name,
            body: JSON.stringify(r.arguments ?? r.parameters ?? {})
          });
          continue;
        }
      }
    }

    // Case C: fenced XML containing a tool_call envelope inside.
    if (tag === 'xml' || tag === '') {
      const xmlHits = findXmlToolCalls(body);
      for (const x of xmlHits) {
        // Re-anchor positions to the outer text so de-overlap works.
        hits.push({ ...x, start: blockStart, end: blockEnd });
      }
    }
  }
  return hits;
}

function stripInnerNativeWrapper(body: string): { name: string; body: string } {
  const trimmed = body.trim();
  const repaired = repairJson(trimmed);
  if (repaired && typeof repaired === 'object' && !Array.isArray(repaired)) {
    const r = repaired as Record<string, unknown>;
    if (typeof r.name === 'string') {
      return { name: r.name, body: JSON.stringify(r.arguments ?? r.parameters ?? {}) };
    }
  }
  return { name: '', body: trimmed };
}

/** Find Anthropic-style `<function_calls><invoke name="X"><parameter name="k">v</parameter>...</invoke></function_calls>` blocks. */
function findFunctionInvokeBlocks(text: string): RawHit[] {
  const hits: RawHit[] = [];
  const re = /<invoke\s+name\s*=\s*["']([^"']+)["']\s*>([\s\S]*?)<\/invoke>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const name = m[1];
    const inner = m[2];
    const params: Record<string, unknown> = {};
    const paramRe = /<parameter\s+name\s*=\s*["']([^"']+)["']\s*>([\s\S]*?)<\/parameter>/gi;
    let pm: RegExpExecArray | null;
    while ((pm = paramRe.exec(inner)) !== null) {
      const k = pm[1];
      const raw = pm[2];
      // Try to parse the value as JSON first (numbers, booleans, arrays);
      // fall back to the raw string.
      const repaired = repairJson(raw);
      params[k] = repaired === undefined ? raw : repaired;
    }
    hits.push({
      start: m.index,
      end: m.index + m[0].length,
      name,
      body: JSON.stringify(params)
    });
  }
  return hits;
}

/** Find a bare native-shape JSON object on its own line — `{"name":"X","arguments":{...}}`.
 *  Conservative: only accepts top-level objects with a string `name` field and
 *  an object-typed `arguments`/`parameters` sibling. */
function findBareNativeObjects(text: string): RawHit[] {
  const hits: RawHit[] = [];
  // Walk every `{` looking for a balanced object that parses as the native
  // shape. Cheap because we bail fast on non-`{`/non-name shapes.
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue;
    // Reject if we're inside a tool_call or fenced block (prefer those finders).
    if (isInsidePriorEnvelope(text, i)) continue;
    const end = findBalancedEnd(text, i);
    if (end < 0) continue;
    const slice = text.slice(i, end + 1);
    // Cheap reject before paying for repairJson.
    if (!/"name"\s*:\s*"[A-Za-z_][\w]*"/.test(slice)) continue;
    if (!/"(?:arguments|parameters|args|input)"\s*:/.test(slice)) {
      // Allow no-args native call only if `name` is the only key.
      const repairedNoArgs = repairJson(slice);
      if (!isNoArgsNative(repairedNoArgs)) {
        i = end;
        continue;
      }
      const r = repairedNoArgs as Record<string, unknown>;
      hits.push({ start: i, end: end + 1, name: String(r.name), body: '{}' });
      i = end;
      continue;
    }
    const repaired = repairJson(slice);
    if (!repaired || typeof repaired !== 'object' || Array.isArray(repaired)) {
      i = end;
      continue;
    }
    const r = repaired as Record<string, unknown>;
    if (typeof r.name !== 'string') { i = end; continue; }
    const inner = r.arguments ?? r.parameters ?? r.args ?? r.input;
    hits.push({
      start: i,
      end: end + 1,
      name: r.name,
      body: typeof inner === 'string' ? inner : JSON.stringify(inner ?? {})
    });
    i = end;
  }
  return hits;
}

function isNoArgsNative(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  return keys.length === 1 && keys[0] === 'name' && typeof obj.name === 'string';
}

function isInsidePriorEnvelope(text: string, pos: number): boolean {
  // Crude: look back ~200 chars for an unclosed `<tool_call ...>` or
  // ```fence open. False positives are fine — the de-overlap pass after
  // sorting handles them; this is just a perf gate.
  const tail = text.slice(Math.max(0, pos - 4000), pos);
  const lastOpenTag = tail.lastIndexOf('<tool_call');
  if (lastOpenTag >= 0) {
    const lastCloseTag = tail.lastIndexOf('</tool_call>');
    if (lastCloseTag < lastOpenTag) return true;
  }
  const lastFence = tail.lastIndexOf('```');
  if (lastFence >= 0) {
    const after = tail.slice(lastFence);
    // Odd number of fences in tail = currently inside a fence.
    const count = (tail.match(/```/g) || []).length;
    if (count % 2 === 1) return true;
    void after;
  }
  return false;
}

function findBalancedEnd(text: string, start: number): number {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (c === '\\') { esc = true; continue; }
      if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}
