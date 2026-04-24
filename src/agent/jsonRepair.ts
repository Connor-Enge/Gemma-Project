// JSON repair pipeline for tool-call bodies emitted by small local models.
//
// Small models (Gemma 4B in particular) routinely produce JSON that is
// almost-but-not-quite valid: trailing commas, single quotes, line comments,
// unescaped control characters inside strings, double-encoded payloads,
// stray prose before/after the object, etc.
//
// `repairJson` returns the parsed value on success or `undefined` on failure.
// It tries progressively more aggressive repairs but never throws — the parser
// callers fall back to a `{raw: body}` envelope when every stage fails.
//
// Order matters: cheap, safe transforms first; lossy ones (single→double
// quote conversion) last, only when nothing else worked.

const PARSE_STAGES: Array<(s: string) => string> = [
  s => s,
  stripFence,
  stripPrePostJunk,
  stripLineComments,
  stripBlockComments,
  stripTrailingCommas,
  escapeBareControlChars,
  s => stripFence(stripTrailingCommas(stripLineComments(s))),
  s => escapeBareControlChars(stripFence(stripTrailingCommas(s))),
  s => escapeBareControlChars(stripFence(stripTrailingCommas(stripLineComments(s)))),
  singleToDoubleQuotes,
  s => stripTrailingCommas(singleToDoubleQuotes(s)),
  s => escapeBareControlChars(stripTrailingCommas(singleToDoubleQuotes(s)))
];

export function repairJson(input: string): unknown | undefined {
  if (typeof input !== 'string') return undefined;
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  // Double-encoded JSON (`"{\"a\":1}"`) must be unwrapped BEFORE any other
  // stage — otherwise the very first identity-parse succeeds but returns the
  // inner string instead of an object, and the caller can't tell the
  // difference. Recurse once on the inner payload; deeper wrapping is
  // pathological enough that we don't try further.
  const unwrapped = unwrapDoubleEncoded(trimmed);
  if (unwrapped !== trimmed) {
    const inner = repairJson(unwrapped);
    if (inner !== undefined) return inner;
  }
  for (const stage of PARSE_STAGES) {
    const candidate = stage(trimmed);
    if (!candidate) continue;
    const parsed = tryParse(candidate);
    if (parsed === undefined) continue;
    // A bare-string parse is almost always a sign of a double-encoded payload
    // (e.g., `"{...}"` we already tried to unwrap but with prose around it).
    // If the result is a string AND looks like JSON, try parsing it once more.
    if (typeof parsed === 'string') {
      if (/^\s*[{[]/.test(parsed)) {
        const inner = repairJson(parsed);
        if (inner !== undefined) return inner;
      }
      // Bare strings are returned (callers like findFunctionInvokeBlocks rely
      // on this for primitive parameter values like "42" or "true").
      return parsed;
    }
    return parsed;
  }
  return undefined;
}

function tryParse(s: string): unknown | undefined {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

/** Strip ```json / ```tool_call / ``` fences around the payload. */
export function stripFence(s: string): string {
  const t = s.trim();
  const m = /^```(?:json|tool_call|xml)?\s*\n?([\s\S]*?)\n?```$/.exec(t);
  if (m) return m[1].trim();
  // Single open fence with no close (model truncated): take everything after.
  const open = /^```(?:json|tool_call|xml)?\s*\n([\s\S]*)$/.exec(t);
  if (open) return open[1].trim();
  return t;
}

/** Drop prose before the first `{`/`[` and after the matching balanced close.
 *  Conservative: only acts when there's clear non-JSON noise on the edges. */
export function stripPrePostJunk(s: string): string {
  const t = s.trim();
  const start = firstStructuralOpen(t);
  if (start < 0) return t;
  const end = findBalancedEnd(t, start);
  if (end < 0) return t;
  // If the object/array spans the whole string already, no-op.
  if (start === 0 && end === t.length - 1) return t;
  return t.slice(start, end + 1);
}

function firstStructuralOpen(s: string): number {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x7B /* { */ || c === 0x5B /* [ */) return i;
  }
  return -1;
}

function findBalancedEnd(s: string, start: number): number {
  const open = s.charCodeAt(start);
  const close = open === 0x7B ? 0x7D /* } */ : 0x5D /* ] */;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (c === 0x5C /* \ */) { esc = true; continue; }
      if (c === 0x22 /* " */) inStr = false;
      continue;
    }
    if (c === 0x22) { inStr = true; continue; }
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Strip `// ...` line comments outside string literals. */
export function stripLineComments(s: string): string {
  return walkOutsideStrings(s, (out, ch, rest, i) => {
    if (ch === '/' && rest[i + 1] === '/') {
      const nl = rest.indexOf('\n', i + 2);
      return { written: '', advance: nl < 0 ? rest.length - i : nl - i };
    }
    return null;
  });
}

/** Strip `/* ... *\/` block comments outside string literals. */
export function stripBlockComments(s: string): string {
  return walkOutsideStrings(s, (out, ch, rest, i) => {
    if (ch === '/' && rest[i + 1] === '*') {
      const close = rest.indexOf('*/', i + 2);
      return { written: '', advance: close < 0 ? rest.length - i : close + 2 - i };
    }
    return null;
  });
}

/** Strip trailing commas before `}` or `]`. */
export function stripTrailingCommas(s: string): string {
  return walkOutsideStrings(s, (out, ch, rest, i) => {
    if (ch !== ',') return null;
    let j = i + 1;
    while (j < rest.length && /\s/.test(rest[j])) j++;
    if (rest[j] === '}' || rest[j] === ']') return { written: '', advance: 1 };
    return null;
  });
}

/** Escape literal newlines, tabs, and other control chars that appear inside
 *  string literals (where JSON requires `\n`, `\t`, etc.). Models routinely
 *  emit raw `\n` bytes inside long content fields. */
export function escapeBareControlChars(s: string): string {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const code = s.charCodeAt(i);
    if (!inStr) {
      if (ch === '"') { inStr = true; out += ch; continue; }
      out += ch;
      continue;
    }
    if (esc) { esc = false; out += ch; continue; }
    if (ch === '\\') { esc = true; out += ch; continue; }
    if (ch === '"') { inStr = false; out += ch; continue; }
    if (code === 0x0A) { out += '\\n'; continue; }
    if (code === 0x0D) { out += '\\r'; continue; }
    if (code === 0x09) { out += '\\t'; continue; }
    if (code === 0x08) { out += '\\b'; continue; }
    if (code === 0x0C) { out += '\\f'; continue; }
    if (code < 0x20) { out += '\\u' + code.toString(16).padStart(4, '0'); continue; }
    out += ch;
  }
  return out;
}

/** Convert single-quoted strings to double-quoted. Conservative: skips
 *  contractions inside double-quoted strings and keeps escape semantics. */
export function singleToDoubleQuotes(s: string): string {
  // Quick reject: if the input contains no single quotes outside double-quoted
  // regions, no work to do.
  if (!s.includes("'")) return s;
  let out = '';
  let inDouble = false;
  let inSingle = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (esc) { esc = false; out += ch; continue; }
    if (ch === '\\') { esc = true; out += ch; continue; }
    if (inDouble) {
      if (ch === '"') inDouble = false;
      out += ch;
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
        out += '"';
        continue;
      }
      // Escape stray double quotes inside the converted string.
      if (ch === '"') { out += '\\"'; continue; }
      // Encode bare control chars as we go.
      const c = ch.charCodeAt(0);
      if (c === 0x0A) { out += '\\n'; continue; }
      if (c === 0x0D) { out += '\\r'; continue; }
      if (c === 0x09) { out += '\\t'; continue; }
      out += ch;
      continue;
    }
    if (ch === '"') { inDouble = true; out += ch; continue; }
    if (ch === "'") {
      // Only treat as a string opener when it's structurally positioned
      // (after `:`, `,`, `[`, `{`, or whitespace at the start). Inside
      // bare identifiers we leave it alone.
      const prev = lastNonSpace(out);
      if (prev === '' || prev === ':' || prev === ',' || prev === '[' || prev === '{') {
        inSingle = true;
        out += '"';
        continue;
      }
    }
    out += ch;
  }
  // If we ended inside a single-quoted string, close it defensively.
  if (inSingle) out += '"';
  return out;
}

function lastNonSpace(s: string): string {
  for (let i = s.length - 1; i >= 0; i--) {
    if (!/\s/.test(s[i])) return s[i];
  }
  return '';
}

/** Some servers (or zealous models) double-encode the args field as a JSON
 *  string — `"{\"path\":\"x\"}"`. Detect and unwrap one level. */
export function unwrapDoubleEncoded(s: string): string {
  const t = s.trim();
  if (!(t.startsWith('"') && t.endsWith('"') && t.length >= 4)) return t;
  try {
    const inner = JSON.parse(t);
    if (typeof inner === 'string') return inner.trim();
  } catch { /* not a wrapped JSON string */ }
  return t;
}

interface WalkAction { written: string; advance: number; }

function walkOutsideStrings(
  s: string,
  visit: (out: string, ch: string, rest: string, i: number) => WalkAction | null
): string {
  let out = '';
  let inStr = false;
  let esc = false;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (inStr) {
      if (esc) { esc = false; out += ch; i++; continue; }
      if (ch === '\\') { esc = true; out += ch; i++; continue; }
      if (ch === '"') { inStr = false; out += ch; i++; continue; }
      out += ch; i++;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; i++; continue; }
    const action = visit(out, ch, s, i);
    if (action) {
      out += action.written;
      i += action.advance;
      continue;
    }
    out += ch; i++;
  }
  return out;
}
