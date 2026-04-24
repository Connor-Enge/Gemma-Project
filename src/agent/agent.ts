import * as fs from 'fs/promises';
import * as path from 'path';
import { ChatMessage, OutMsg } from '../types';
import { streamChat, StreamResult, ApiStyle, type ToolForRequest, type NativeToolCall } from '../gemmaClient';
import {
  dispatch,
  getTool,
  listTools,
  type ToolContext,
  type ToolResult,
  type ToolDefinition
} from './toolRegistry';
import { parseToolCalls, type ParsedCall } from './toolCallParser';
import { resolveToolName, coerceArgs } from './aliases';
import type { Approvals } from './approvals';
import type { Trajectory } from './trajectory';
import { compact, estimateTokens } from './compaction';
import { defaultGrammarCoordinator } from './grammar';
import { route as skillRoute, type RouteDecision } from '../skills/router';
import {
  activateSkill as activatorActivate,
  deactivateSkill as activatorDeactivate,
  listActive as listActiveSkills
} from '../skills/activator';
import { findSkillById } from '../skills/registry';
import { contextForSkill } from '../skills/repoMap';
import { applyEdits } from './tools/editFile';

export type PermissionMode = 'approve-all' | 'auto-safe' | 'yolo';

export interface StreamConfig {
  endpoint: string;
  apiStyle: ApiStyle;
  apiKey?: string;
  model: string;
  temperature: number;
  topP: number;
  numCtx: number;
  /** Optional GBNF grammar (llama.cpp only). Populated by Vertical A week 4. */
  grammar?: string;
  /** Tinkering: forwarded to gemmaClient's watchdog on apiStyle=ollama-generate. */
  maxStreamChars?: number;
  /** Tinkering: forwarded to gemmaClient's watchdog on apiStyle=ollama-generate. */
  proseBudgetChars?: number;
}

/** Shape of a pre-approval diff preview request. Mirrors B's DiffPreviewRequest
 *  but kept local so agent/ doesn't import from editor/. */
export interface EditPreview {
  path: string;
  oldText: string;
  newText: string;
  title?: string;
}

export interface AgentRunOptions {
  message: string;
  /** Prior turns in this conversation. The agent appends its own new messages but
   *  never mutates this. */
  history: ChatMessage[];
  workspaceRoot: string;
  sessionId: string;
  signal: AbortSignal;
  emit: (event: OutMsg) => void;
  approvals: Approvals;
  /** User-authored system prompt (from `gemmaChatExp.systemPrompt`). Optional. */
  userSystemPrompt?: string;
  streamConfig: StreamConfig;
  onAssistantToken?: (token: string) => void;
  maxIterations: number;
  permissionMode: PermissionMode;
  /** Optional trajectory logger. When provided, every turn/tool call/event is recorded. */
  trajectory?: Trajectory;
  /** Active persona for router bias (from `gemmaChatExp.skills.activePersona`). */
  activePersona?: string;
  /** When true, agent auto-routes via C's router at the start of every turn. */
  enableRouter?: boolean;
  /** When true, a writeFile/editFile tool emits a `diffPreviewRequest` via
   *  `previewEdit` before the approval prompt. */
  autoShowDiff?: boolean;
  /** When true, after a successful writeFile/editFile the agent auto-dispatches
   *  `read_diagnostics` on the affected paths. Tool must be registered by B. */
  feedDiagnostics?: boolean;
  /** Optional diff-preview hook. Agent calls this before emitting `approvalRequest`
   *  for writeFile/editFile. chatView supplies B's `showDiffPreview`. */
  previewEdit?: (preview: EditPreview) => Promise<void>;
  /** Optional multi-file diff-preview hook. Not currently used (editFile is
   *  single-file today) but declared so the plan §2.4 hook exists. */
  previewEdits?: (previews: EditPreview[]) => Promise<void>;
  /** Tinkering knob: percent of numCtx at which to trigger compaction.
   *  Clamped to [20, 95]. Defaults to 70. */
  compactionThresholdPercent?: number;
}

export interface AgentTurnResult {
  finalText: string;
  /** Messages to append to caller's history (user, assistant, tool-results). */
  appendMessages: ChatMessage[];
  iterations: number;
  finished: boolean;
}

export type StreamFn = typeof streamChat;

/** Entry point. `runAgentTurn` owns one user turn through (possibly many) tool iterations. */
export async function runAgentTurn(
  opts: AgentRunOptions,
  stream: StreamFn = streamChat
): Promise<AgentTurnResult> {
  const appended: ChatMessage[] = [];
  appended.push({ role: 'user', content: opts.message, createdAt: Date.now() });

  // Router-driven skill auto-activation (integration §1.3). Runs once per user
  // turn before the first model call. Failures here are non-fatal — the agent
  // keeps running with whatever skills are currently active.
  if (opts.enableRouter) {
    await maybeAutoRouteAndActivate(opts, appended);
  }

  const systemPrompt = buildSystemPrompt(opts.userSystemPrompt, listTools());
  let finished = false;
  let finalText = '';
  let iteration = 0;

  // Trajectory: begin the turn on first iteration only; subsequent iterations
  // within the same user message share the same turnId so their tool calls
  // aggregate together.
  let turnId = -1;
  const traj = opts.trajectory;

  // Week 7+ watchdog recovery counters. Each watchdog is allowed a small number
  // of recovery attempts (system-note coaching + retry) before we accept the
  // degraded output and exit the loop.
  const RECOVERY_LIMIT = { repetition: 2, oversized: 1, proseOnly: 2, idleTimeout: 2, totalTimeout: 1 };
  const recovered = { repetition: 0, oversized: 0, proseOnly: 0, idleTimeout: 0, totalTimeout: 0 };

  while (iteration < opts.maxIterations) {
    if (opts.signal.aborted) break;
    iteration++;

    if (traj && turnId === -1) {
      turnId = traj.beginTurn(opts.sessionId, iteration, opts.message);
    }

    let messages = buildMessages(systemPrompt, opts.history, appended);

    // Compaction: if we're approaching numCtx, compact before the stream call.
    // Target is `compactionThresholdPercent`% of numCtx so the model has room
    // to respond. Default 70%, user-tunable via gemmaChatExp.agent.compactionThresholdPercent.
    const thresholdPct = Math.max(20, Math.min(95, opts.compactionThresholdPercent ?? 70));
    const target = Math.floor(opts.streamConfig.numCtx * (thresholdPct / 100));
    const approxTokens = estimateTokens(messages);
    if (approxTokens > target) {
      const res = compact({ messages, targetTokens: target });
      if (res.stageApplied > 0) {
        opts.emit({
          type: 'compaction',
          strategy: res.strategy,
          tokensReclaimed: res.tokensReclaimed
        });
        if (traj) traj.recordEvent(turnId, 'compaction', {
          strategy: res.strategy,
          tokensReclaimed: res.tokensReclaimed,
          stageApplied: res.stageApplied
        });
        messages = res.messages;
      }
    }
    const streamText = { ref: '' };

    // Per-iteration grammar resolution. If a skill's activation wrote a new
    // grammar to the coordinator, it takes precedence over the turn-level one.
    const skillGrammar = defaultGrammarCoordinator.getActive().grammar;
    const activeGrammar = skillGrammar || opts.streamConfig.grammar;

    // Native tool calling: translate the registered ToolDefinitions into the
    // shape Ollama's /api/chat and OpenAI /v1/chat/completions accept. When the
    // server honors these, we get structured `tool_calls` back on StreamResult
    // (see toolCallsForThisTurn below), which is far more reliable than
    // parsing `<tool_call>` XML from free-form text — especially on 4B-class
    // models. The XML path remains as a fallback for servers / models that
    // ignore the `tools` field.
    const nativeTools = toolDefinitionsToRequest(listTools());

    let streamResult: StreamResult;
    try {
      streamResult = await stream({
        endpoint: opts.streamConfig.endpoint,
        apiStyle: opts.streamConfig.apiStyle,
        apiKey: opts.streamConfig.apiKey,
        model: opts.streamConfig.model,
        temperature: opts.streamConfig.temperature,
        topP: opts.streamConfig.topP,
        numCtx: opts.streamConfig.numCtx,
        messages,
        signal: opts.signal,
        grammar: activeGrammar,
        maxStreamChars: opts.streamConfig.maxStreamChars,
        proseBudgetChars: opts.streamConfig.proseBudgetChars,
        tools: nativeTools.length > 0 ? nativeTools : undefined,
        onToken: t => {
          streamText.ref += t;
          opts.onAssistantToken?.(t);
        }
      });
    } catch (e) {
      const err = e as Error;
      opts.emit({ type: 'modelWarning', text: `Stream failed: ${err.message}`, kind: 'prose-only' });
      if (traj) traj.recordEvent(turnId, 'stream-error', { message: err.message });
      break;
    }

    emitWatchdogWarnings(opts.emit, streamResult, traj, turnId);

    const assistantText = streamResult.text || streamText.ref;
    appended.push({ role: 'assistant', content: assistantText, createdAt: Date.now() });

    // Week 7+ — active recovery. Each of these paths either (a) injects a
    // coaching system note and continues to the next iteration, or (b) accepts
    // the degraded output as final when the recovery budget is exhausted.
    if (streamResult.repetition) {
      if (recovered.repetition >= RECOVERY_LIMIT.repetition) {
        finalText = assistantText || '[agent aborted: repetition loop, recovery exhausted]';
        break;
      }
      recovered.repetition++;
      appended.push(noteMessage(
        'You were repeating the same content. Summarize your progress and either call `finish` with a summary, or take a different approach.'
      ));
      continue;
    }

    if (streamResult.oversized) {
      if (recovered.oversized >= RECOVERY_LIMIT.oversized) {
        finalText = assistantText || '[Stream cut short: oversized tool call, recovery exhausted]';
        break;
      }
      recovered.oversized++;
      appended.push(noteMessage(
        'The last tool call grew too large before closing. Split the work into smaller steps — e.g., one file edit at a time.'
      ));
      continue;
    }

    if (streamResult.timedOut === 'total') {
      if (recovered.totalTimeout >= RECOVERY_LIMIT.totalTimeout) {
        finalText = assistantText || '[Stream timed out, recovery exhausted]';
        break;
      }
      recovered.totalTimeout++;
      appended.push(noteMessage('Your previous response hit the total-time watchdog. Be concise and focus on one action.'));
      continue;
    }

    if (streamResult.timedOut === 'idle') {
      if (recovered.idleTimeout >= RECOVERY_LIMIT.idleTimeout) {
        finalText = assistantText || '[Stream idle-timed-out, recovery exhausted]';
        break;
      }
      recovered.idleTimeout++;
      appended.push(noteMessage('Your last response stalled mid-stream. Try again with a clear next action.'));
      continue;
    }

    // Prefer native tool_calls (structured JSON from the server's tools API)
    // over XML parsed from free text. If the server returned native calls,
    // we merge them into the ParseResult shape so the rest of the loop
    // doesn't need to know which path produced them.
    const xmlParsed = parseToolCalls(assistantText, {
      idPrefix: `c${iteration}`,
      isRegistered: name => !!getTool(name)
    });
    const nativeCalls = nativeCallsToParsed(streamResult.nativeToolCalls, `n${iteration}`)
      .map(c => ({
        ...c,
        name: resolveToolName(c.name, n => !!getTool(n)),
        args: coerceArgs(resolveToolName(c.name, n => !!getTool(n)), c.args)
      }));
    const parsed: { calls: ParsedCall[]; plainText: string } = nativeCalls.length > 0
      ? { calls: nativeCalls, plainText: assistantText }
      : xmlParsed;
    if (parsed.calls.length === 0) {
      if (streamResult.proseOnly && recovered.proseOnly < RECOVERY_LIMIT.proseOnly) {
        recovered.proseOnly++;
        appended.push(noteMessage(
          'No tool call was emitted. If the task is done, call `finish` with a summary. Otherwise, call the next required tool.'
        ));
        continue;
      }
      finalText = (parsed.plainText || assistantText).trim();
      break;
    }

    for (const call of parsed.calls) {
      if (opts.signal.aborted) break;
      const step = await handleCall(call, opts, turnId);
      appended.push({ role: 'tool', content: step.historyContent, createdAt: Date.now() });
      // Post-dispatch plumbing: artifactCreated emission (§1.1) + diagnostics
      // feedback (§2.5). Both are best-effort and must not break the loop.
      if (step.artifactPaths?.length) {
        for (const p of step.artifactPaths) {
          opts.emit({ type: 'artifactCreated', path: p, kind: guessArtifactKind(p) });
        }
      }
      if (opts.feedDiagnostics && step.triggerDiagnostics && step.artifactPaths?.length) {
        const diagMsg = await runReadDiagnostics(step.artifactPaths, opts);
        if (diagMsg) appended.push(diagMsg);
      }
      if (step.finished) {
        finished = true;
        finalText = step.finalText;
        break;
      }
    }
    if (finished) break;
  }

  if (iteration >= opts.maxIterations && !finished) {
    opts.emit({ type: 'phaseEnd', name: 'turn', failed: true });
    finalText = finalText || `[Agent reached maxIterations=${opts.maxIterations} without calling finish]`;
  }

  if (traj && turnId >= 0) traj.endTurn(turnId, finalText, finished);

  return { finalText, appendMessages: appended, iterations: iteration, finished };
}

interface StepResult {
  historyContent: string;
  finished: boolean;
  finalText: string;
  /** Echoed from the tool's ToolResult for post-dispatch plumbing. */
  artifactPaths?: string[];
  /** True when this was a writeFile/editFile call that succeeded. */
  triggerDiagnostics?: boolean;
}

async function handleCall(call: ParsedCall, opts: AgentRunOptions, turnId: number): Promise<StepResult> {
  opts.emit({ type: 'toolCall', id: call.id, name: call.name, args: asObject(call.args) });

  const tool = getTool(call.name);
  if (!tool) {
    const known = listTools().map(t => t.name);
    const suggestion = nearestName(call.name, known);
    const lines: string[] = [`Unknown tool: ${call.name}.`];
    if (suggestion) lines.push(`Did you mean "${suggestion}"?`);
    if (known.length) lines.push(`Available tools: ${known.join(', ')}.`);
    const msg = lines.join(' ');
    opts.emit({ type: 'toolResult', id: call.id, name: call.name, content: msg, isError: true });
    opts.trajectory?.recordToolCall(call.id, turnId, call.name, call.args, { content: msg, isError: true });
    return { historyContent: formatToolResult(call.name, { content: msg, isError: true }), finished: false, finalText: '' };
  }

  const isEditing = call.name === 'writeFile' || call.name === 'editFile';
  // Diff preview pre-approval (§2.4). Best-effort — errors here don't abort
  // the tool call; the user still sees the approval prompt.
  if (isEditing && opts.autoShowDiff && opts.previewEdit) {
    try {
      const preview = await computeEditPreview(call.name, call.args, opts.workspaceRoot);
      if (preview) await opts.previewEdit(preview);
    } catch {
      // Preview failures are non-fatal — continue to approval.
    }
  }

  if (shouldRequestApproval(tool.requiresApproval, opts.permissionMode)) {
    const approved = await opts.approvals.request({
      id: call.id,
      // Integration §2.4 + §1.1: editing tools surface as kind='edit' so B's
      // approval UI can show the diff preview; other tools pass through their name.
      kind: isEditing ? 'edit' : tool.name,
      summary: `Tool "${tool.name}" — ${tool.description}`,
      detail: JSON.stringify(asObject(call.args), null, 2)
    });
    if (!approved) {
      const msg = 'User denied approval.';
      opts.emit({ type: 'toolResult', id: call.id, name: call.name, content: msg, isError: true });
      opts.trajectory?.recordToolCall(call.id, turnId, call.name, call.args, { content: msg, isError: true });
      return { historyContent: formatToolResult(call.name, { content: msg, isError: true }), finished: false, finalText: '' };
    }
  }

  const ctx: ToolContext = {
    sessionId: opts.sessionId,
    workspaceRoot: opts.workspaceRoot,
    signal: opts.signal,
    emitEvent: opts.emit
  };
  const result = await dispatch(call.name, call.args, ctx);
  // On schema/parse failures, append a one-line schema hint so the model knows
  // exactly what to fix on its next attempt. Never overrides the original
  // error — this is purely additive coaching.
  if (result.isError && needsSchemaCoaching(call.args, result.content)) {
    const schema = JSON.stringify(tool.schema ?? {});
    result.content = `${result.content}\n\nExpected schema for "${call.name}": ${schema}\nReceived args: ${JSON.stringify(asObject(call.args))}`;
  }
  opts.emit({ type: 'toolResult', id: call.id, name: call.name, content: result.content, isError: result.isError });
  opts.trajectory?.recordToolCall(call.id, turnId, call.name, call.args, result);

  const stepCommon = {
    artifactPaths: result.artifactPaths,
    triggerDiagnostics: isEditing && !result.isError
  };

  if (call.name === 'finish') {
    const summary = pluckSummary(call.args);
    return {
      historyContent: formatToolResult(call.name, result),
      finished: true,
      finalText: summary || result.content,
      ...stepCommon
    };
  }
  return {
    historyContent: formatToolResult(call.name, result),
    finished: false,
    finalText: '',
    ...stepCommon
  };
}

function shouldRequestApproval(requiresApproval: boolean, mode: PermissionMode): boolean {
  if (mode === 'yolo') return false;
  if (mode === 'auto-safe') return requiresApproval;
  return true; // approve-all: prompt on every call
}

function emitWatchdogWarnings(
  emit: (e: OutMsg) => void,
  result: StreamResult,
  trajectory?: Trajectory,
  turnId?: number
): void {
  const record = (type: string, data: unknown) => {
    if (trajectory && turnId !== undefined && turnId >= 0) trajectory.recordEvent(turnId, type, data);
  };
  if (result.repetition) {
    emit({ type: 'modelWarning', text: 'Repetition loop detected — stream was cut short.', kind: 'repetition' });
    record('watchdog', { kind: 'repetition' });
  }
  if (result.oversized) {
    emit({ type: 'modelWarning', text: 'Tool call grew past the stream cap — split the task.', kind: 'oversized' });
    record('watchdog', { kind: 'oversized' });
  }
  if (result.proseOnly) {
    emit({ type: 'modelWarning', text: 'Model produced prose only — no tool call emitted.', kind: 'prose-only' });
    record('watchdog', { kind: 'prose-only' });
  }
  if (result.timedOut) {
    record('watchdog', { kind: 'timedOut', mode: result.timedOut });
  }
}

/** Translate the in-memory ToolDefinition catalog into the request shape
 *  accepted by Ollama `/api/chat` and OpenAI `/v1/chat/completions`. Both
 *  endpoints use the same `tools: [{type:'function', function:{...}}]` schema;
 *  the parameters field is the JSON Schema we already store on each tool. */
export function toolDefinitionsToRequest(tools: ToolDefinition[]): ToolForRequest[] {
  return tools.map(t => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      // ToolDefinition.schema is already a JSON Schema object; pass through
      // directly so tools can express `required`, `enum`, nested objects, etc.
      parameters: t.schema ?? { type: 'object', properties: {} }
    }
  }));
}

/** Convert server-native tool_calls into the ParsedCall shape the agent loop
 *  already knows how to dispatch. Separate IDs (`n{iter}-{idx}`) so native and
 *  XML-parsed calls don't collide if both show up in the same turn. */
export function nativeCallsToParsed(calls: NativeToolCall[] | undefined, idPrefix: string): ParsedCall[] {
  if (!calls || calls.length === 0) return [];
  return calls.map((c, i) => ({
    id: c.id && c.id.length > 0 ? c.id : `${idPrefix}-${i + 1}`,
    name: c.name,
    args: c.arguments,
    raw: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments ?? {})
  }));
}

function buildSystemPrompt(userSystemPrompt: string | undefined, tools: ToolDefinition[]): string {
  const toolList = tools
    .map(t => `- ${t.name}: ${t.description}\n    schema: ${JSON.stringify(t.schema)}`)
    .join('\n');
  const core = [
    'You are an AI coding agent with filesystem and shell access via tools.',
    '',
    'Available tools:',
    toolList || '(no tools available)',
    '',
    'To call a tool, emit exactly:',
    '<tool_call name="TOOL_NAME">',
    '{"argName":"argValue"}',
    '</tool_call>',
    '',
    'Tool-call rules:',
    '- The body of a tool_call must be valid JSON (an object of arguments).',
    '- Use the EXACT tool name as listed above. Examples: writeFile (not write_file), readFile (not read_file).',
    '- Use the EXACT argument keys from the schema. writeFile takes "path" and "content" (not "file_path", "text", or "body").',
    '- One tool_call per file. Do not bundle multiple files into one writeFile.',
    '- After every tool_call you will receive a [TOOL_NAME] result block. Read it before deciding the next step.',
    '- When finished, call the `finish` tool. Do not produce prose alone once the task is done.',
    '- Prefer read-only tools (readFile, listDir) before destructive ones (writeFile, bash).',
    '',
    'JSON escape rules for content fields:',
    '- Newlines inside strings must be \\n (two characters), not a literal newline.',
    '- Double quotes inside strings must be \\".',
    '- Backslashes must be \\\\.',
    '- Backticks (`) and single quotes (\') do NOT need escaping in JSON.',
    '',
    'Example — write a JS file with template literals (backticks are fine in JSON):',
    '<tool_call name="writeFile">',
    '{"path":"hello.js","content":"const name = \'world\';\\nconsole.log(`hello ${name}`);\\n"}',
    '</tool_call>',
    '',
    'Anti-patterns — do NOT do these:',
    '- Do NOT wrap the JSON body in a markdown code fence inside the tool_call.',
    '- Do NOT emit `<tool_call>` text and then describe the call — the tool ONLY runs when the JSON parses.',
    '- Do NOT claim a tool failed unless you see a [TOOL_NAME ERROR] block in the conversation.',
    '- Do NOT paste file content as prose to the user; always use writeFile.'
  ].join('\n');
  return userSystemPrompt ? `${userSystemPrompt}\n\n---\n\n${core}` : core;
}

function buildMessages(systemPrompt: string, history: ChatMessage[], appended: ChatMessage[]): ChatMessage[] {
  return [{ role: 'system', content: systemPrompt }, ...history, ...appended];
}

function asObject(args: unknown): object {
  if (args && typeof args === 'object') return args as object;
  return { value: args };
}

function pluckSummary(args: unknown): string {
  if (args && typeof args === 'object' && 'summary' in args) {
    const s = (args as Record<string, unknown>).summary;
    if (typeof s === 'string') return s;
  }
  return '';
}

function formatToolResult(name: string, r: Pick<ToolResult, 'content' | 'isError'>): string {
  const hdr = r.isError ? `[${name} ERROR]` : `[${name}]`;
  return `${hdr}\n${r.content}`;
}

function noteMessage(text: string): ChatMessage {
  return { role: 'system', content: `[agent-note] ${text}`, createdAt: Date.now() };
}

/** Find the closest registered name for a typo / variant the model emitted.
 *  Levenshtein-on-lowercase, capped at distance 4 so totally-different names
 *  don't get a misleading suggestion. */
function nearestName(name: string, candidates: string[]): string | null {
  if (!name || candidates.length === 0) return null;
  const lower = name.toLowerCase();
  let best: string | null = null;
  let bestDist = Infinity;
  for (const c of candidates) {
    const d = editDistance(lower, c.toLowerCase());
    if (d < bestDist) { best = c; bestDist = d; }
  }
  return bestDist <= Math.min(4, Math.floor(name.length / 2) + 1) ? best : null;
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const al = a.length, bl = b.length;
  if (al === 0) return bl;
  if (bl === 0) return al;
  let prev = new Array<number>(bl + 1);
  let cur = new Array<number>(bl + 1);
  for (let j = 0; j <= bl; j++) prev[j] = j;
  for (let i = 1; i <= al; i++) {
    cur[0] = i;
    for (let j = 1; j <= bl; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[bl];
}

/** A tool error needs schema coaching when the args were either unparseable
 *  (`{raw: "..."}`) or the tool's own parser rejected them with a typical
 *  "must be an object/string with X" message. */
function needsSchemaCoaching(args: unknown, content: string): boolean {
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    const o = args as Record<string, unknown>;
    if ('raw' in o && Object.keys(o).length === 1) return true;
  }
  return /\bargs must be\b|\bis required and must be\b|\bmust be an? (?:object|string|array|number)\b|\bmust be a non-empty\b/i.test(content);
}

// ─── Integration helpers (§1.1 / §1.3 / §2.4 / §2.5 / §2.8) ───────────

function guessArtifactKind(p: string): string {
  const ext = path.extname(p).toLowerCase().replace(/^\./, '');
  const map: Record<string, string> = {
    md: 'text/markdown',
    txt: 'text/plain',
    json: 'application/json',
    ts: 'text/typescript',
    tsx: 'text/typescript',
    js: 'text/javascript',
    py: 'text/python',
    docx: 'document/docx',
    xlsx: 'document/xlsx',
    pptx: 'document/pptx',
    pdf: 'document/pdf',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    svg: 'image/svg+xml'
  };
  return map[ext] || `file/${ext || 'unknown'}`;
}

async function runReadDiagnostics(paths: string[], opts: AgentRunOptions): Promise<ChatMessage | null> {
  const tool = getTool('read_diagnostics');
  if (!tool) return null;
  const ctx: ToolContext = {
    sessionId: opts.sessionId,
    workspaceRoot: opts.workspaceRoot,
    signal: opts.signal,
    emitEvent: opts.emit
  };
  try {
    const result = await dispatch('read_diagnostics', { paths }, ctx);
    return {
      role: 'tool',
      content: formatToolResult('read_diagnostics', result),
      createdAt: Date.now()
    };
  } catch {
    return null;
  }
}

async function computeEditPreview(
  toolName: string,
  args: unknown,
  workspaceRoot: string
): Promise<EditPreview | null> {
  if (!args || typeof args !== 'object') return null;
  const a = args as Record<string, unknown>;
  const rel = typeof a.path === 'string' ? a.path : '';
  if (!rel) return null;
  const abs = path.resolve(workspaceRoot, rel);
  let oldText = '';
  try { oldText = await fs.readFile(abs, 'utf8'); } catch { oldText = ''; }

  if (toolName === 'writeFile' && typeof a.content === 'string') {
    return { path: rel, oldText, newText: a.content, title: `${rel} — proposed edit` };
  }
  if (toolName === 'editFile' && Array.isArray(a.edits)) {
    const { finalContent } = await applyEdits(abs, a.edits as { search: string; replace: string }[]);
    return { path: rel, oldText, newText: finalContent, title: `${rel} — proposed edit` };
  }
  return null;
}

async function maybeAutoRouteAndActivate(
  opts: AgentRunOptions,
  appended: ChatMessage[]
): Promise<void> {
  const active = listActiveSkills();
  const currentlyActive = active[0]?.id ?? null;
  let decision: RouteDecision;
  try {
    decision = await skillRoute({
      message: opts.message,
      recentMessages: opts.history.slice(-6),
      activePersona: opts.activePersona,
      activeSkill: currentlyActive
    });
  } catch {
    return;
  }
  if (!decision.skillName) return;
  if (decision.confidence < 0.55) return;
  if (decision.skillName === currentlyActive) return;

  const record = findSkillById(decision.skillName);
  if (!record) return;

  // Deactivate whatever was previously active — skills don't stack.
  for (const a of active) {
    activatorDeactivate(a.id, { emitEvent: opts.emit });
  }
  defaultGrammarCoordinator.clear();

  try {
    const handle = await activatorActivate(record, {
      emitEvent: opts.emit
    }, { reason: decision.reason });

    // Hot-swap grammar if the skill ships one.
    if (handle.grammarPath) {
      try {
        const body = await fs.readFile(handle.grammarPath, 'utf8');
        defaultGrammarCoordinator.setActive({ grammar: body, source: 'skill' });
      } catch { /* non-fatal */ }
    }

    // RepoMap context injection (§2.8). Inject top-N file references so the
    // model sees them without waiting for a readFile round-trip.
    try {
      const files = await contextForSkill({
        workspaceRoot: opts.workspaceRoot,
        message: opts.message,
        skillId: handle.id,
        budgetFiles: 5
      });
      if (files.length > 0) {
        const lines = files.map(f => `  - ${f.path}${f.reasons?.length ? ` (${f.reasons.join(', ')})` : ''}`);
        appended.push(noteMessage(
          `Skill "${handle.id}" activated. Repo-map suggests starting with these files:\n${lines.join('\n')}`
        ));
      }
    } catch { /* repoMap is best-effort */ }
  } catch {
    // Activation failure: keep running with whatever skills survived.
  }
}

/** Deactivates every active skill and clears any skill-provided grammar. Call
 *  from chatView on cancel() / newSession() so the next turn starts clean. */
export function deactivateAllActiveSkills(emit: (e: OutMsg) => void): void {
  for (const a of listActiveSkills()) {
    activatorDeactivate(a.id, { emitEvent: emit });
  }
  defaultGrammarCoordinator.clear();
}
