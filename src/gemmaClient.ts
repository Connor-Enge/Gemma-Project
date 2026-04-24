import * as http from 'http';
import * as https from 'https';
import { URL } from 'url';
import { ChatMessage } from './types';

export type ApiStyle = 'ollama' | 'ollama-generate' | 'openai';

/**
 * Pluggable logger — agent.ts or any caller can inject one. Using a plug
 * instead of a direct import avoids pulling vscode (our log module depends
 * on it) into environments that might load this file without vscode
 * (unit tests). If no wire-logger is configured, wire logs are dropped.
 */
export interface WireLogger {
  debug(msg: string, ...data: unknown[]): void;
  warn(msg: string, ...data: unknown[]): void;
}
let WIRE_LOG: WireLogger | null = null;
export function setWireLogger(l: WireLogger | null): void {
  WIRE_LOG = l;
}
function wlog(level: 'debug' | 'warn', msg: string, ...data: unknown[]): void {
  // Mirror warnings (timeouts, errors) to stdout when running headless so
  // stalls surface in the terminal even if no wire logger is attached.
  if (level === 'warn' && process.env.GEMMA_WIRE_STDOUT === '1') {
    // eslint-disable-next-line no-console
    console.log(`[wire:warn] ${new Date().toISOString().slice(11,19)} ${msg}`);
  }
  if (!WIRE_LOG) return;
  WIRE_LOG[level](msg, ...data);
}

/** Native tool definition shape accepted by Ollama `/api/chat` and OpenAI-compat
 *  `/v1/chat/completions`. Callers that want structured tool calls (as opposed
 *  to prompt-engineered XML) populate `StreamOptions.tools` with these. */
export interface ToolForRequest {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: unknown;
  };
}

/** Native tool call returned by the server (Ollama: `message.tool_calls[].function`;
 *  OpenAI: `delta.tool_calls[].function`). Arguments may arrive as a JSON
 *  string (OpenAI) or a pre-parsed object (Ollama); the client normalizes to
 *  `unknown` and the caller may re-parse as needed. */
export interface NativeToolCall {
  id?: string;
  name: string;
  arguments: unknown;
}

export interface StreamOptions {
  endpoint: string;
  apiStyle: ApiStyle;
  apiKey?: string;
  model: string;
  temperature: number;
  topP: number;
  numCtx: number;
  messages: ChatMessage[];
  signal: AbortSignal;
  onToken: (token: string) => void;
  /**
   * Optional GBNF grammar for constrained decoding.
   *
   * Honored only on `apiStyle=openai` (llama.cpp accepts a `grammar` extension
   * field on /v1/chat/completions). For Ollama protocols we log a warning and
   * ignore — prompt-engineered tool-call format remains in force.
   */
  grammar?: string;
  /** Tinkering: cap on stream chars once a tool_call marker is seen. When the
   *  streamed text passes this, the watchdog kills the stream with `oversized`.
   *  Default 24000. Bump this to generate larger single-file writes. */
  maxStreamChars?: number;
  /** Tinkering: budget for prose-only output before the watchdog bails with
   *  `proseOnly`. Default 1800. Raise if your prompts legitimately need longer
   *  preambles before calling a tool. */
  proseBudgetChars?: number;
  /** Native tool definitions forwarded to the server. When populated:
   *   - apiStyle=ollama: included as `tools: [...]` on /api/chat
   *   - apiStyle=openai: included as `tools: [...]` on /v1/chat/completions
   *   - apiStyle=ollama-generate: ignored (raw-prompt path has no tool channel)
   *  Native tool calls the model emits are surfaced via StreamResult.nativeToolCalls. */
  tools?: ToolForRequest[];
}

export interface StreamResult {
  text: string;
  /** Input and output token counts, if the server reports them. */
  inputTokens?: number;
  outputTokens?: number;
  /** Set when a watchdog cut the stream short. Callers treat this as a
   *  "too big for the model; split the task" hint rather than a hard error. */
  timedOut?: 'idle' | 'total';
  /** Set when the stream was cut short because the model produced only
   *  prose with no tool_call marker — a retry signal for the agent loop. */
  proseOnly?: boolean;
  /** Set when a tool_call grew past the max stream size without closing. */
  oversized?: boolean;
  /** Set when a content-duplication loop was detected mid-stream. */
  repetition?: boolean;
  /** Native tool calls the server returned via its tool-calling API (Ollama's
   *  `message.tool_calls` or OpenAI's `delta.tool_calls`). When present, the
   *  agent prefers these over parsing XML from `text`. */
  nativeToolCalls?: NativeToolCall[];
}

/**
 * Streams a chat completion. Supports Ollama's native NDJSON protocol
 * and OpenAI-compatible SSE (llama.cpp, LM Studio, vLLM, etc.).
 */
export async function streamChat(opts: StreamOptions): Promise<StreamResult> {
  if (opts.apiStyle === 'openai') return streamOpenAI(opts);
  if (opts.grammar) {
    wlog('warn', `wire ◀ grammar passed with apiStyle=${opts.apiStyle} — ignored (only llama.cpp via apiStyle=openai supports GBNF)`);
  }
  if (opts.apiStyle === 'ollama-generate') return streamOllamaGenerate(opts);
  return streamOllama(opts);
}

export async function listModels(endpoint: string, apiStyle: ApiStyle, apiKey?: string): Promise<string[]> {
  const p = apiStyle === 'openai' ? '/v1/models' : '/api/tags';
  const url = new URL(p, endpoint);
  return await new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.get(
      url,
      {
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined
      } as http.RequestOptions,
      res => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', c => (data += c));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            if (apiStyle === 'openai') {
              resolve((parsed.data ?? []).map((m: { id: string }) => m.id));
            } else {
              resolve((parsed.models ?? []).map((m: { name: string }) => m.name));
            }
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('error', reject);
  });
}

function mergedMessages(messages: ChatMessage[]): { role: 'system' | 'user' | 'assistant'; content: string }[] {
  return messages.map(m => ({
    role: m.role === 'tool' ? 'user' : m.role,
    content: m.content
  }));
}

function streamOllama(opts: StreamOptions): Promise<StreamResult> {
  const url = new URL('/api/chat', opts.endpoint);
  const payload: Record<string, unknown> = {
    model: opts.model,
    stream: true,
    options: {
      temperature: opts.temperature,
      top_p: opts.topP,
      num_ctx: opts.numCtx,
      // Explicit -1 = unlimited per-response tokens. Older Ollama versions
      // default to 128, which truncates mid-writeFile on large single-file
      // generations. Users who want a cap can set agent.maxStreamChars and
      // rely on the /api/generate watchdog path instead.
      num_predict: -1
    },
    messages: mergedMessages(opts.messages)
  };
  if (opts.tools && opts.tools.length > 0) payload.tools = opts.tools;
  const body = JSON.stringify(payload);

  return httpStream(url, body, opts, (line, state) => {
    try {
      const msg = JSON.parse(line);
      const tok: string | undefined = msg?.message?.content;
      if (tok) {
        state.text += tok;
        opts.onToken(tok);
      }
      // Ollama streams native tool_calls on `message.tool_calls` — often in the
      // final chunk but the server may also stream them progressively. We
      // accumulate any that show up in any chunk and normalize to NativeToolCall.
      const rawCalls: unknown = msg?.message?.tool_calls;
      if (Array.isArray(rawCalls) && rawCalls.length > 0) {
        if (!state.nativeToolCalls) state.nativeToolCalls = [];
        for (const rc of rawCalls as Array<Record<string, unknown>>) {
          const fn = (rc.function ?? {}) as Record<string, unknown>;
          const name = typeof fn.name === 'string' ? fn.name : '';
          if (!name) continue;
          // Ollama returns arguments as a pre-parsed object; normalize defensively.
          let args: unknown = fn.arguments;
          if (typeof args === 'string') {
            try { args = JSON.parse(args); } catch { /* leave as string */ }
          }
          state.nativeToolCalls.push({
            id: typeof rc.id === 'string' ? rc.id : undefined,
            name,
            arguments: args ?? {}
          });
        }
      }
      if (typeof msg?.prompt_eval_count === 'number') state.inputTokens = msg.prompt_eval_count;
      if (typeof msg?.eval_count === 'number') state.outputTokens = msg.eval_count;
      return msg?.done === true;
    } catch {
      return false;
    }
  }, opts.apiKey);
}

/**
 * Ollama's /api/generate endpoint: single-prompt raw completion. We flatten
 * chat messages into a plain-text transcript ("User: …\nAssistant: …\n").
 * This BYPASSES the model's chat template AND Ollama's native tool-call
 * parser (gemma4 PARSER directive), so the model's ```tool_call fence
 * arrives at the client intact. Use this for gemma-code to avoid the
 * gemma4 parser eating tool calls on format mismatches.
 */
function streamOllamaGenerate(opts: StreamOptions): Promise<StreamResult> {
  const url = new URL('/api/generate', opts.endpoint);
  const prompt = flattenToPrompt(opts.messages);
  const body = JSON.stringify({
    model: opts.model,
    stream: true,
    options: {
      temperature: opts.temperature,
      top_p: opts.topP,
      num_ctx: opts.numCtx,
      // Broaden stop sequences — small local models sometimes drift into
      // hallucinated Q/A turns (`\nA: ...`, `\nHuman: ...`) once context gets
      // long; every one of these patterns ends a generation cleanly before
      // the fake next turn starts.
      stop: [
        '\nUser:', '\nuser:',
        '\nHuman:', '\nhuman:',
        '\nQ:', '\nA:',
        '\nSystem:', '\nsystem:',
        '\n[SYSTEM',
        // Additional A:/Assistant: variants seen in output where the model
        // invents a "A: ..." dialog turn with no leading newline after a
        // double-newline paragraph break.
        '\n\nA:', '\n\nAssistant:'
        // NOTE: do NOT add stops that match `tool_result(...)` — that string
        // is present in our FLATTENED INPUT PROMPT (via `User: tool_result
        // (web_search):\n...`). Ollama applies stop sequences to the
        // prompt+response concatenation, so matching the input produces
        // 0-token output. The prompt-echo pathology is instead caught by
        // the wire-level watchdog below (state.text check for "tool_result(").
      ]
    },
    // raw:true bypasses BOTH the Modelfile's TEMPLATE and its PARSER. We send
    // the already-flattened prompt as-is and Ollama streams raw model tokens
    // back. Without this, a Modelfile with `PARSER gemma4` (common for
    // gemma-code tuned builds) silently eats the output — Ollama reports
    // eval_count=196 but returns `response:""`.
    raw: true,
    prompt
  });

  // Stream-level early-stops (two modes, both SIGNAL a retry — they don't
  // abort the turn):
  //
  //  (1) COMPLETE TOOL_CALL detected → resolve now so the agent executes
  //      it without waiting for the model to drone on.
  //
  //  (2) PROSE-ONLY mode → the model wrote N chars of text with no sign
  //      of a tool_call (no `"name":`, no `tool_call`, no `call`). It's
  //      "deferring" — describing what it WILL do instead of doing it.
  //      Cutting the stream early lets the agent immediately retry the
  //      iteration with a "emit tool_call NOW" prepended prompt instead
  //      of burning the full 180s budget on prose.
  let sawToolCall = false;
  let tokensSinceCheck = 0;
  const PROSE_BUDGET_CHARS = Math.max(200, opts.proseBudgetChars ?? 1800);
  // Tool_call shape seen but the content field is ballooning — catches
  // the "model emitted 23K chars of repeated content inside a write_file"
  // pathology that no downstream gate can fix because it fires only AFTER
  // the tool_call parses. The cap is loose enough to accommodate a legit
  // single-file write but tight enough to kill a runaway loop within
  // seconds. Tinkering: gemmaChatExp.agent.maxStreamChars.
  const MAX_STREAM_CHARS = Math.max(2000, opts.maxStreamChars ?? 24000);
  // Repetition detector: conservative — only fires on unambiguous runaway
  // loops, not legitimate enumeration or template output. Requires:
  //   - total text > 3000 chars (give room for normal structured responses)
  //   - the SAME 120-char window appearing 6+ times within a contiguous
  //     1500-char tail (true stuck-in-loop shape)
  //
  // Previous (4× @ 80-char window across the full tail) false-positive
  // killed a legit web-search summary where items naturally shared header
  // patterns.
  const REPEAT_WINDOW = 120;
  const REPEAT_THRESHOLD = 6;
  const REPEAT_MIN_TOTAL = 3000;
  return httpStream(url, body, opts, (line, state) => {
    try {
      const msg = JSON.parse(line);
      const tok: string | undefined = msg?.response;
      if (tok) {
        state.text += tok;
        opts.onToken(tok);
        tokensSinceCheck++;
        if (tokensSinceCheck >= 20 && state.text.length > 80) {
          tokensSinceCheck = 0;
          // (1) — real tool_call: bail now, execute immediately.
          if (!sawToolCall && containsCompleteToolCall(state.text)) {
            sawToolCall = true;
            wlog('debug', `wire ◀ tool_call detected mid-stream at ${state.text.length} chars — stopping stream early`);
            return true;
          }
          // (2) — prose-only deferral: once we've blown past the budget
          // with zero sign of a tool_call forming, signal the caller so
          // it can RETRY with a forceful "emit tool_call NOW" prompt.
          if (!sawToolCall && state.text.length > PROSE_BUDGET_CHARS && !hasAnyToolCallMarker(state.text)) {
            state.proseOnly = true;
            wlog('debug', `wire ◀ prose-only ${state.text.length} chars with no tool_call marker — stopping early to trigger retry`);
            return true;
          }
          // (3) — OVERSIZED tool_call: the text looks like a tool_call
          // (name seen) but it keeps growing without reaching a balanced
          // closure. Kill the stream so the agent can retry with a
          // "split into incremental writes" reminder rather than waiting
          // 180s for timeout and wasting the whole budget.
          if (state.text.length > MAX_STREAM_CHARS && hasAnyToolCallMarker(state.text)) {
            state.oversized = true;
            wlog('warn', `wire ◀ oversized tool_call ${state.text.length} chars without closure — killing stream to force split retry`);
            return true;
          }
          // (4) — REPETITION loop: same 120-char window appearing 6+
          // times in a contiguous tail means the model is stuck
          // copying a block over and over (seen in the 23K-char
          // write_file case). Tuned to not fire on legit enumeration
          // / template responses that naturally share short patterns.
          if (state.text.length > REPEAT_MIN_TOTAL && detectRepetitionLoop(state.text, REPEAT_WINDOW, REPEAT_THRESHOLD)) {
            state.repetition = true;
            wlog('warn', `wire ◀ repetition loop detected at ${state.text.length} chars — killing stream`);
            return true;
          }
          // (5) — DEFERRAL LOOP: the model is stuck re-stating what it
          // "will" do without actually doing it. Specifically detects
          // 3+ repetitions of the same sentence starting with
          // "I will" / "I'm going to" / "I'll" / "Next I'll" in the
          // current stream. This is the shape that produced the 9×
          // "I will perform a web search..." paste.
          if (state.text.length > 600 && detectDeferralLoop(state.text)) {
            state.repetition = true;
            wlog('warn', `wire ◀ deferral loop detected at ${state.text.length} chars — killing stream to force tool_call`);
            return true;
          }
          // (6) — NESTED-ARGUMENTS loop: model emits `{"arguments":
          // {"arguments": {"arguments":...` hundreds of levels deep. My
          // 5-level toCallFromJson unwrap can't handle 200 levels; the
          // fix is to kill the stream the moment this shape appears.
          // Threshold of 4 catches the Gemma "arguments":{"arguments":{"arguments":...
          // regression at ~100-120 chars instead of ~270. Anything legitimate
          // would have DIFFERENT keys between nestings (e.g. `outer` → `arguments`
          // → `something_else`), so 4 consecutive `"arguments":{` literals is
          // an unambiguous pathology signal.
          if (state.text.length > 120 && /(?:"arguments":\s*\{\s*){4,}/.test(state.text)) {
            state.repetition = true;
            wlog('warn', `wire ◀ nested-arguments loop detected at ${state.text.length} chars — killing stream`);
            return true;
          }
          // (7) — PROMPT-ECHO loop: model replays substantial chunks of the
          // input prompt back as its own output, then emits fake "A:" /
          // "Assistant:" turns. Reported shape: the response includes
          // "tool_result(web_search):" (our input wrapper) followed by
          // omitted / synthesized result lines, then "A: tool_result(...)"
          // repeated. The stop-sequence list catches the \n prefix forms,
          // but the model sometimes starts the response WITH the echo
          // (no leading \n), so stops miss. Watchdog: if the output
          // contains any known-wrapper signature and the stream is past
          // 200 chars, kill it.
          // Three cheap signatures catch the echo loop at different stages:
          //   (a) any `tool_result(` in the output — our input wrapper being
          //       replayed. The model never legitimately emits this token
          //       (tool_results are injected by the harness, never by the
          //       model itself).
          //   (b) `A: tool_result(` or `Assistant: tool_result(` anywhere —
          //       the fake dialog-turn shape seen in the live connect-4 log.
          //   (c) 2+ occurrences of `tool_result(` — if it appeared once by
          //       mistake we cut immediately; 2 is a loop forming.
          if (state.text.length > 100 && /tool_result\(/.test(state.text)) {
            state.repetition = true;
            wlog('warn', `wire ◀ prompt-echo loop detected at ${state.text.length} chars (model emitted tool_result wrapper in its own output) — killing stream`);
            return true;
          }
        }
      }
      if (typeof msg?.prompt_eval_count === 'number') state.inputTokens = msg.prompt_eval_count;
      if (typeof msg?.eval_count === 'number') state.outputTokens = msg.eval_count;
      return msg?.done === true;
    } catch {
      return false;
    }
  }, opts.apiKey);
}

/**
 * Detect the "I will do X" deferral loop — classic small-model failure
 * mode where the model re-states its upcoming plan instead of emitting
 * a tool_call. Specifically: 3+ sentences in the stream that start with
 * a future-tense first-person phrase within a 1000-char tail.
 *
 * Unlike the general repetition detector, this triggers on DEFERRAL
 * PATTERN, not exact-string repeats — catches cases where the model
 * varies the wording slightly each time ("I will", then "I'll", etc.).
 */
function detectDeferralLoop(text: string): boolean {
  const tail = text.slice(-1500);
  // Match sentences that start with a future-tense first-person commitment.
  const FUTURE_START = /(?:^|[.!?]\s+|\n\s*)(I\s+(?:will|am\s+going\s+to|'ll|shall|plan\s+to|need\s+to|am\s+about\s+to)|Next\s+I\s+(?:will|'ll)|I\s+(?:will\s+now|will\s+then)|Let\s+me\s+(?:now|then)?)\b/gi;
  const matches = Array.from(tail.matchAll(FUTURE_START));
  if (matches.length < 3) return false;
  // 5+ future-tense starts in 1500 chars is unambiguously a deferral loop
  // — well beyond any legitimate prose density. This handles the LONG
  // loop case where matches span wider than any contiguity window.
  if (matches.length >= 5) return true;
  // For 3-4 matches, require density: any 3 consecutive matches within
  // a 700-char span = loop. Avoids false positives on prose that has
  // one "I will" early and one later for unrelated reasons.
  const positions = matches.map(m => m.index ?? 0);
  for (let i = 0; i + 2 < positions.length; i++) {
    if (positions[i + 2] - positions[i] < 700) return true;
  }
  return false;
}

/**
 * Detect a true content-duplication loop: same ≥120-char window appearing
 * threshold+ times in a CONTIGUOUS stretch of the stream tail. Requires
 * contiguity so legitimate enumeration (each research result has a header
 * shape) doesn't trip the detector — a real loop has the repetitions
 * back-to-back with no intervening content.
 */
function detectRepetitionLoop(text: string, windowSize: number, threshold: number): boolean {
  // Only look at the last 1500 chars — a true loop will have its
  // repetitions there, and we avoid counting patterns that happened long
  // ago in the response.
  const tail = text.slice(-1500);
  if (tail.length < windowSize * threshold) return false;
  // Sample candidate windows from the tail and, for each, check whether
  // the threshold occurrences are CONTIGUOUS (each occurrence starts
  // within ~windowSize + 40 chars of the previous end — i.e. no
  // significant gap between repeats).
  const MAX_GAP = windowSize + 40;
  for (let start = 0; start <= tail.length - windowSize; start += 60) {
    const window = tail.slice(start, start + windowSize);
    if (/^\s*$/.test(window) || /^(.)\1{10,}$/.test(window)) continue;
    let count = 0;
    let lastEnd = -1;
    let idx = 0;
    while ((idx = tail.indexOf(window, idx)) !== -1) {
      if (lastEnd >= 0 && idx - lastEnd > MAX_GAP) {
        // Gap too large — reset the run. We want contiguous repeats.
        count = 1;
      } else {
        count++;
      }
      lastEnd = idx + windowSize;
      if (count >= threshold) return true;
      idx += windowSize;
    }
  }
  return false;
}

/**
 * Weak check for ANY incipient tool_call marker — used to decide whether
 * the model is trickling toward a call or is pure prose. Cheaper than
 * containsCompleteToolCall; false negatives are fine (we just wait longer).
 */
function hasAnyToolCallMarker(text: string): boolean {
  return /(?:^|\n)\s*(?:tool_call|call)\s*[:\s]*\n?\{/.test(text)
    || /```(?:tool_call|json)?\s*\n/.test(text)
    || /"name"\s*:\s*"[A-Za-z_][A-Za-z0-9_]*"/.test(text);
}

/**
 * Lightweight mid-stream detector for a complete tool_call. Matches both
 * fenced (```tool_call ... ```) and bare (tool_call\n{...}) shapes. Parses
 * the embedded JSON to confirm it's balanced and carries a `name` field.
 * Returns true on the first complete call found.
 */
function containsCompleteToolCall(text: string): boolean {
  // Fenced: opening fence + eventual closing fence anywhere after.
  const fenced = /```(?:tool_call|json)?\s*\n([\s\S]*?)```/.exec(text);
  if (fenced) {
    if (hasBalancedNamedJson(fenced[1])) return true;
  }
  // Bare `tool_call\n{...}` or `call\n{...}` — keep scanning for balanced `{...}`.
  const bareRe = /(?:^|\n)\s*(?:tool_call|call)\s*[:\s]*\n?(\{)/g;
  let m: RegExpExecArray | null;
  while ((m = bareRe.exec(text)) !== null) {
    const start = m.index + m[0].lastIndexOf('{');
    if (hasBalancedObjectFrom(text, start)) {
      // Verify it actually parses and has a name field.
      const end = findBalancedEnd(text, start);
      if (end > 0) {
        const slice = text.slice(start, end + 1);
        try {
          const parsed = JSON.parse(slice);
          if (parsed && typeof parsed === 'object' && typeof parsed.name === 'string' && parsed.name.length > 0) return true;
        } catch { /* not yet balanced or invalid */ }
      }
    }
  }
  return false;
}

function hasBalancedNamedJson(s: string): boolean {
  const start = s.indexOf('{');
  if (start < 0) return false;
  const end = findBalancedEnd(s, start);
  if (end < 0) return false;
  try {
    const parsed = JSON.parse(s.slice(start, end + 1));
    return !!(parsed && typeof parsed === 'object' && typeof parsed.name === 'string' && parsed.name.length > 0);
  } catch { return false; }
}

function hasBalancedObjectFrom(text: string, start: number): boolean {
  return findBalancedEnd(text, start) > 0;
}

function findBalancedEnd(text: string, start: number): number {
  let depth = 0, inStr = false, esc = false;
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

function flattenToPrompt(messages: ChatMessage[]): string {
  const parts: string[] = [];
  let systemBuf: string[] = [];
  for (const m of messages) {
    if (m.role === 'system') {
      systemBuf.push(m.content);
    } else {
      if (systemBuf.length) {
        parts.push(systemBuf.join('\n\n'));
        parts.push('');
        systemBuf = [];
      }
      if (m.role === 'user') parts.push(`User: ${m.content}`);
      else if (m.role === 'assistant') parts.push(`Assistant: ${m.content}`);
      else if (m.role === 'tool') parts.push(`User: ${m.content}`);
    }
  }
  if (systemBuf.length) {
    parts.unshift(systemBuf.join('\n\n') + '\n');
  }
  parts.push('Assistant:');
  return parts.join('\n\n');
}

function streamOpenAI(opts: StreamOptions): Promise<StreamResult> {
  const url = new URL('/v1/chat/completions', opts.endpoint);
  const payload: Record<string, unknown> = {
    model: opts.model,
    stream: true,
    temperature: opts.temperature,
    top_p: opts.topP,
    messages: mergedMessages(opts.messages)
  };
  // llama.cpp server accepts a `grammar` field (GBNF) via its OpenAI-compat
  // endpoint. Pass through when present; non-llama.cpp servers should ignore.
  if (opts.grammar) payload.grammar = opts.grammar;
  if (opts.tools && opts.tools.length > 0) payload.tools = opts.tools;
  const body = JSON.stringify(payload);

  // OpenAI streams tool calls as delta.tool_calls chunks that may arrive split
  // across multiple SSE events. We accumulate by index and emit once complete.
  const toolAccum = new Map<number, { id?: string; name?: string; argBuf: string }>();
  const flushToolAccum = (state: ParserState): void => {
    if (toolAccum.size === 0) return;
    if (!state.nativeToolCalls) state.nativeToolCalls = [];
    for (const [, entry] of toolAccum) {
      if (!entry.name) continue;
      let args: unknown = entry.argBuf;
      if (typeof args === 'string') {
        try { args = JSON.parse(args); } catch { /* leave as string */ }
      }
      state.nativeToolCalls.push({
        id: entry.id,
        name: entry.name,
        arguments: args ?? {}
      });
    }
  };

  return httpStream(
    url,
    body,
    opts,
    (raw, state) => {
      for (const line of raw.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        if (data === '[DONE]') {
          flushToolAccum(state);
          return true;
        }
        try {
          const msg = JSON.parse(data);
          const delta: string | undefined = msg?.choices?.[0]?.delta?.content;
          if (delta) {
            state.text += delta;
            opts.onToken(delta);
          }
          const tcDeltas: unknown = msg?.choices?.[0]?.delta?.tool_calls;
          if (Array.isArray(tcDeltas)) {
            for (const d of tcDeltas as Array<Record<string, unknown>>) {
              const index = typeof d.index === 'number' ? d.index : 0;
              const entry = toolAccum.get(index) ?? { argBuf: '' };
              if (typeof d.id === 'string') entry.id = d.id;
              const fn = (d.function ?? {}) as Record<string, unknown>;
              if (typeof fn.name === 'string' && fn.name) entry.name = fn.name;
              if (typeof fn.arguments === 'string') entry.argBuf += fn.arguments;
              toolAccum.set(index, entry);
            }
          }
          if (msg?.usage) {
            state.inputTokens = msg.usage.prompt_tokens;
            state.outputTokens = msg.usage.completion_tokens;
          }
          if (msg?.choices?.[0]?.finish_reason) return false; // wait for [DONE]
        } catch {
          /* partial */
        }
      }
      return false;
    },
    opts.apiKey
  );
}

interface ParserState {
  text: string;
  inputTokens?: number;
  outputTokens?: number;
  /** Set when the stream was cut short by a watchdog. Signals callers to
   *  consider the prompt too big and split the phase. */
  timedOut?: 'idle' | 'total';
  /** Set when we stopped the stream because the model was generating prose
   *  with no tool_call shape — the agent should retry with forceful prompt. */
  proseOnly?: boolean;
  /** Set when the tool_call shape grew past MAX_STREAM_CHARS without
   *  closing. Agent retries with "split into incremental writes" nudge. */
  oversized?: boolean;
  /** Set when we detected a content-repetition loop mid-stream. */
  repetition?: boolean;
  /** Populated when the server emitted native tool_calls during the stream. */
  nativeToolCalls?: NativeToolCall[];
}

function httpStream(
  url: URL,
  body: string,
  opts: StreamOptions,
  onLine: (line: string, state: ParserState) => boolean,
  apiKey?: string
): Promise<StreamResult> {
  return new Promise<StreamResult>((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body).toString()
    };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
    wlog('debug', `wire ▶ POST ${url.href} bodyBytes=${Buffer.byteLength(body)}`);
    // Dump the first 800 chars of the request body so you can tell if the
    // prompt looks sane at a glance.
    wlog('debug', `wire ▶ body-preview: ${body.slice(0, 800)}${body.length > 800 ? `…[+${body.length - 800}]` : ''}`);
    const req = lib.request(
      {
        method: 'POST',
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        headers
      },
      res => {
        wlog('debug', `wire ◀ HTTP ${res.statusCode} ${res.statusMessage ?? ''}`);
        if (res.statusCode && res.statusCode >= 400) {
          let err = '';
          res.on('data', c => (err += c.toString()));
          res.on('end', () => {
            wlog('warn', `wire ◀ error body: ${err}`);
            // Include endpoint + apiStyle context so humanize / users can
            // diagnose the misconfiguration without needing to check logs.
            const apiKeyState = apiKey ? 'apiKey=set' : 'apiKey=MISSING';
            reject(new Error(
              `HTTP ${res.statusCode} from ${url.origin}${url.pathname} ` +
              `(apiStyle=${opts.apiStyle}, ${apiKeyState}): ${err || res.statusMessage}`
            ));
          });
          return;
        }
        const state: ParserState = { text: '' };
        let buffer = '';
        let rawBytes = 0;
        let rawLines = 0;
        const firstLines: string[] = [];
        const lastLines: string[] = [];
        // Three watchdogs cover the three distinct hang modes:
        //   (1) IDLE: bytes stop arriving mid-stream  (socket went silent)
        //   (2) TOTAL: bytes trickle forever without `done:true`  (Ollama
        //       stuck in a loop generating tokens — real bug seen in the
        //       headless run where each iter took 120s+ with nothing useful)
        //   (3) req.setTimeout (below): socket never responds at all
        //       (TCP connect + TLS + server time-to-first-byte)
        // Timeouts are a SPLIT signal, not a kill signal. When the model
        // takes too long, we assume the ask was too big for this small
        // model in one shot — resolve with whatever text we've already
        // streamed (which often includes a usable tool_call) and let the
        // agent/pipeline loop decide whether to continue or split the
        // phase into smaller sub-phases. Only truly empty streams reject.
        const IDLE_MS = 90_000;
        const TOTAL_MS = 180_000;
        let idleTimer: NodeJS.Timeout | null = null;
        let timedOut: 'idle' | 'total' | null = null;
        const armIdle = () => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            timedOut = 'idle';
            wlog('warn', `wire ◀ idle ${IDLE_MS}ms silent — finishing stream with ${state.text.length} chars so far`);
            req.destroy();
          }, IDLE_MS);
        };
        const totalTimer = setTimeout(() => {
          timedOut = 'total';
          wlog('warn', `wire ◀ total ${TOTAL_MS}ms elapsed — finishing stream with ${state.text.length} chars so far (split hint)`);
          req.destroy();
        }, TOTAL_MS);
        armIdle();
        res.setEncoding('utf8');
        res.on('data', chunk => {
          armIdle();
          rawBytes += chunk.length;
          buffer += chunk;
          let idx: number;
          while ((idx = buffer.indexOf('\n\n')) >= 0 || (idx = buffer.indexOf('\n')) >= 0) {
            // Prefer SSE event boundary (\n\n) if present; otherwise process line-by-line.
            const delim = buffer.indexOf('\n\n') >= 0 ? '\n\n' : '\n';
            const nIdx = buffer.indexOf(delim);
            if (nIdx < 0) break;
            const line = buffer.slice(0, nIdx);
            buffer = buffer.slice(nIdx + delim.length);
            if (!line.trim()) continue;
            rawLines++;
            if (firstLines.length < 3) firstLines.push(line.slice(0, 400));
            lastLines.push(line.slice(0, 400));
            if (lastLines.length > 3) lastLines.shift();
            if (onLine(line, state)) {
              if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
              clearTimeout(totalTimer);
              wlog('debug', `wire ◀ done after ${rawLines} lines, ${rawBytes} bytes, text=${state.text.length} chars`);
              if (firstLines.length) wlog('debug', `wire ◀ first lines: ${firstLines.join(' | ')}`);
              // Destroy the underlying HTTP socket so Ollama stops generating.
              // Without this the data handler keeps firing on every subsequent
              // chunk — each one re-detects the same watchdog condition and
              // logs a duplicate warning, while Ollama burns compute producing
              // tokens we'll never read. Also: if the agent retries, the new
              // request queues behind the still-running one, stalling out.
              try { res.destroy(); } catch { /* already closed */ }
              try { req.destroy(); } catch { /* already closed */ }
              resolve(state);
              return;
            }
          }
        });
        res.on('end', () => {
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
          clearTimeout(totalTimer);
          wlog('debug', `wire ◀ stream end. lines=${rawLines} bytes=${rawBytes} text=${state.text.length} chars`);
          if (state.text.length === 0) {
            wlog('warn', `wire ◀ EMPTY TEXT. firstLines=${JSON.stringify(firstLines)} lastLines=${JSON.stringify(lastLines)}`);
          }
          state.timedOut = timedOut ?? undefined;
          resolve(state);
        });
        res.on('error', err => {
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
          clearTimeout(totalTimer);
          // Timeout-driven destroys resolve with partial text rather than
          // rejecting — small models often emit a complete tool_call early
          // and then drift; we want to execute that tool_call instead of
          // throwing away the iteration.
          if (timedOut) {
            state.timedOut = timedOut;
            wlog('debug', `wire ◀ ${timedOut} timeout — resolving with ${state.text.length} chars partial`);
            return resolve(state);
          }
          wlog('warn', `wire ◀ error: ${err.message}`);
          reject(err);
        });
      }
    );
    req.on('error', err => {
      wlog('warn', `wire ▶ request error: ${err.message}`);
      reject(err);
    });
    // Socket-level timeout: covers the pre-response window (TCP connect +
    // TLS handshake + server time-to-first-byte). The idle watchdog above
    // only arms once `res` fires, so without this an unreachable Ollama
    // (crashed, wrong port, laptop slept, firewall blocked) hangs the
    // whole pipeline forever. 120s is generous enough for slow
    // cold-starts but short enough that a real hang surfaces.
    req.setTimeout(120_000, () => {
      wlog('warn', `wire ▶ req.setTimeout fired — no response bytes in 120s; aborting`);
      req.destroy(new Error('request timeout (120s with no response)'));
    });
    opts.signal.addEventListener('abort', () => req.destroy(new Error('aborted')));
    req.write(body);
    req.end();
  });
}
