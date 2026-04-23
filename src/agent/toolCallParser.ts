// Text-based tool-call parser (Week 2, pre-grammar).
// Recognizes the <tool_call name="..."> JSON </tool_call> format that the
// agent's system prompt instructs the model to emit.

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

const TAG_RE = /<tool_call\s+name\s*=\s*"([^"]+)"\s*>([\s\S]*?)<\/tool_call>/g;

export function parseToolCalls(text: string, idPrefix = 'call'): ParseResult {
  const calls: ParsedCall[] = [];
  let remainder = '';
  let cursor = 0;
  let idx = 0;

  // Reset regex state since TAG_RE is a module-level RegExp with /g.
  TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TAG_RE.exec(text)) !== null) {
    remainder += text.slice(cursor, match.index);
    cursor = match.index + match[0].length;
    const name = match[1];
    const body = match[2].trim();
    calls.push({
      id: `${idPrefix}-${++idx}`,
      name,
      args: parseBody(body),
      raw: body
    });
  }
  remainder += text.slice(cursor);
  return { calls, plainText: remainder };
}

function parseBody(body: string): unknown {
  if (!body) return {};
  // Strip common model-added fencing: ```json ... ``` or ``` ... ```
  const stripped = stripFence(body);
  try {
    return JSON.parse(stripped);
  } catch {
    return { raw: stripped };
  }
}

function stripFence(s: string): string {
  const trimmed = s.trim();
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/.exec(trimmed);
  if (fenced) return fenced[1].trim();
  return trimmed;
}
