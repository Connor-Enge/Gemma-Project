# Delivery Plan v2: Three Parallel Verticals — starting from `gemma-chat-experimental`

Supersedes the previous greenfield delivery plan. Calibrated to the actual fork as described in `ARCHITECTURE.md` of the experimental codebase.

**TL;DR**: the fork already delivers what was ~40% of the previous Vertical B (chat UI, streaming HTTP, error handling, deploy pipeline, webview protocol, safety invariants). That work is **done and frozen**. The three verticals now focus on what's genuinely new, and the critical path shortens from ~16 weeks to roughly ~10 weeks to public beta.

---

## §0. What's already shipped (the starting line)

Treat this section as ground truth for every engineer.

### Preserved and frozen — DO NOT rewrite

- **`media/chat.js`** (924 lines) — hardened webview. All 11 safety invariants from §8 of `ARCHITECTURE.md` must remain intact in every PR that touches it. In particular: `LOG_MAX_CHILDREN=200`, `STREAM_MAX_CHARS=32_768`, `MD_MAX_CHARS=65_536`, no markdown during stream, no idle timers, `safe()` wrap on every listener, `[boot:*]` telemetry.
- **`media/chat.css`** (683 lines) — minimal styles. Add classes; don't restructure.
- **`src/gemmaClient.ts`** (720 lines) — three protocols (Ollama NDJSON, Ollama `/generate`, OpenAI SSE). `StreamResult` already populates watchdog signals (`timedOut`, `proseOnly`, `oversized`, `repetition`) that the fork ignores — pick them up in Vertical A without re-computing them.
- **The webview message protocol** (§4 of `ARCHITECTURE.md`). The webview already knows how to render `toolCall`, `toolEvent`, `toolResult`, `approvalRequest`, `phaseStart`, `phaseEnd`, `todos` — the shapes exist but nothing emits them yet. This is a head start. Never change existing shapes; only add new ones.
- **`scripts/deploy.js`** — the only reliable way to test is `npm run deploy` then Developer: Reload Window. Every engineer must internalize this.
- **The `gemmaChatExp` namespace** — all new settings go under it (e.g., `gemmaChatExp.agent.*`, `gemmaChatExp.skills.*`).

### The existing surface area we build *on top of*

- **Extension host** (Node.js) — `extension.ts`, `chatView.ts`, `gemmaClient.ts`, `log.ts`, `humanErrors.ts`, `types.ts`.
- **Commands** — 6 commands already registered (`openChat`, `newSession`, `stop`, `pickModel`, `showLogs`, `debugDump`).
- **Settings** — 8 settings under `gemmaChatExp.*`. Most model-related. We'll add more.
- **Output channel** — single logger. Every new component writes there via `log.child('tag')`.

### Backend choice reality check

The previous research doc recommended llama.cpp *over* Ollama for grammar reliability. The fork already speaks all three protocols (`apiStyle = ollama | ollama-generate | openai`). Leave that intact. For agent mode specifically — especially when GBNF grammar enforcement matters — recommend users point at llama.cpp's server with `apiStyle=openai`. Don't force the switch; make it a runtime capability check in Vertical A. If `apiStyle=ollama` and the user requests grammar-constrained mode, fall back to prompt-engineering and log a warning.

---

## §1. The revised split

Three verticals, same as before, but scoped to what's actually missing.

| Vertical | Owner | Scope in one line | Greenfield %? |
|---|---|---|---|
| **A. Agent Core** | Engineer A | Turn the 270-line streaming shim into an agent loop — tool calling, grammars, compaction, trajectory logging | ~80% new |
| **B. Editor & Artifact Integration** | Engineer B | Make VS Code itself aware — diffs, diagnostics, file watchers, artifact panel, session history, onboarding | ~60% new |
| **C. Skills & Knowledge Layer** | Engineer C | Skill loader, router, curation pipeline, shipped skill library, verification scripts, repo map | 100% new |

Critical architectural difference from the previous plan: **Vertical A lives inside the same extension host process as B.** There is no separate runtime server. The previous plan's HTTP API between A and B is now a set of module-level TypeScript imports — faster, simpler, and matches the fork's existing shape.

**Vertical C is the only piece that may need a separate process** — specifically for the router model inference (FunctionGemma-270M), which is easiest to run as a Python subprocess with a small HTTP endpoint.

---

## §2. Shared contracts (revised for in-process A+B)

Three contracts. Read these before opening any file.

### 2.1 Contract: Agent events (A emits through webview protocol → B renders)

**This contract already exists.** See §4 of `ARCHITECTURE.md`. The types Vertical A will start emitting are already defined in `chatView.ts::OutMsg`:

```typescript
// Existing shapes in chatView.ts — A just starts emitting them
| { type: 'toolCall'; id: string; name: string; args: object }
| { type: 'toolEvent'; kind: string; callId: string; chunk?: string; text?: string }
| { type: 'toolResult'; id: string; name: string; content: string; isError: boolean }
| { type: 'approvalRequest'; id: string; kind: string; summary: string; detail: string }
| { type: 'todos'; todos: Todo[] }
| { type: 'phaseStart'; name: string; index: number; total: number }
| { type: 'phaseEnd'; name: string; failed: boolean }
```

New shapes A needs to add (and B needs to render):

```typescript
| { type: 'skillActivation'; name: string; source: string; reason: string }
| { type: 'skillDeactivation'; name: string }
| { type: 'compaction'; strategy: string; tokensReclaimed: number }
| { type: 'artifactCreated'; path: string; kind: string }
| { type: 'modelWarning'; text: string; kind: 'repetition' | 'oversized' | 'prose-only' }
```

When adding a new type, edit **both** sides: `chatView.ts::OutMsg` union AND `chat.js::handlers` object. This discipline is already in `ARCHITECTURE.md` §4 — respect it.

### 2.2 Contract: Tool Registry (C registers, A dispatches)

In-process TypeScript API in `src/agent/toolRegistry.ts` (owned by A):

```typescript
export interface ToolDefinition {
  name: string;
  description: string;
  schema: JSONSchema;
  handler: (args: unknown, ctx: ToolContext) => Promise<ToolResult>;
  provider: 'core' | 'skill' | 'extension';
  requiresApproval: boolean;
  allowedInModes?: ('code' | 'assistant')[];
}

export interface ToolContext {
  sessionId: string;
  workspaceRoot: string;
  signal: AbortSignal;
  emitEvent: (event: OutMsg) => void;  // for streaming progress
}

export interface ToolResult {
  content: string;           // trimmed to TOOL_RESULT_MAX_CHARS = 8_000 by the agent
  isError: boolean;
  artifactPaths?: string[];  // if the tool wrote files
}

// Vertical C calls these:
registerTool(tool: ToolDefinition): void;
unregisterTool(name: string): void;
```

Static tools registered by A at startup. Dynamic tools registered by C when a skill activates; unregistered on deactivation.

### 2.3 Contract: Router (C provides, A calls)

In-process TypeScript function (implemented by C in `src/skills/router.ts`):

```typescript
export async function route(input: {
  message: string;
  recentMessages?: ChatMessage[];
  activePersona?: string;
  activeSkill?: string | null;
}): Promise<RouteDecision>;

export interface RouteDecision {
  domain: string | null;       // one of 12 domains, or null
  skillName: string | null;    // a skill within that domain, or null
  confidence: number;          // 0..1
  reason: string;              // for logging and UI
}
```

C's internal implementation may use a Python subprocess with FunctionGemma-270M; A doesn't care. From A's perspective it's just a function.

### 2.4 Contract: Artifacts (C writes, B reads)

Filesystem-based:

```
.agent/artifacts/{sessionId}/
  ├── manifest.json
  └── {timestamp}-{name}.{ext}
```

`manifest.json` example:

```json
{
  "sessionId": "abc123",
  "artifacts": [
    {
      "path": "2026-04-21T14-30-22-proposal.docx",
      "kind": "document/docx",
      "skill": "docx",
      "createdAt": "2026-04-21T14:30:22Z",
      "previewText": "Executive Summary..."
    }
  ]
}
```

C writes; B watches via VS Code's `createFileSystemWatcher`. A emits `artifactCreated` events for real-time feedback.

---

## §3. Week-0 — joint setup (all three engineers together, 2–3 days)

Before verticals begin working independently, do this together:

1. **Fork the repo to `gemma-agent` (or your chosen name).** Keep `gemma-chat-experimental` alive and untouched as a reference.
2. **Lock contracts §2.1–§2.4.** Write a `contracts.md` in the repo. Every inter-vertical interface has a type signature. Any change requires consensus.
3. **Set up CI.** `npm run test` must run a contract-test suite (below) on every PR. Pin Node version and VS Code test runner version.
4. **Write one contract test per contract.** 4 tests total. They should all fail initially — that's fine. They start passing as verticals land work.
5. **Agree on directory layout.** Recommend:

```
src/
├─ extension.ts               # existing, extended by A + B
├─ chatView.ts                # existing, extended by A + B
├─ gemmaClient.ts             # existing, frozen except for grammar parameter
├─ log.ts                     # existing
├─ humanErrors.ts             # existing
├─ types.ts                   # existing, extended
├─ agent/                     # NEW — Vertical A
│   ├─ agent.ts               # the main loop
│   ├─ toolRegistry.ts        # registry + dispatch
│   ├─ grammar.ts             # GBNF management
│   ├─ compaction.ts          # context compaction
│   ├─ trajectory.ts          # SQLite logging
│   └─ tools/                 # core tool impls
│       ├─ readFile.ts
│       ├─ writeFile.ts
│       ├─ editFile.ts        # with Aider cascade
│       ├─ bash.ts
│       ├─ grep.ts
│       ├─ listDir.ts
│       ├─ finish.ts
│       └─ activateSkill.ts
├─ editor/                    # NEW — Vertical B
│   ├─ diffPreview.ts         # vscode.diff wrapper
│   ├─ diagnosticsReader.ts
│   ├─ fileWatcher.ts
│   ├─ artifactPanel.ts       # new webview provider
│   ├─ historyView.ts
│   └─ onboarding.ts
├─ skills/                    # NEW — Vertical C
│   ├─ loader.ts
│   ├─ router.ts              # calls routerBridge
│   ├─ routerBridge.ts        # talks to the Python router process
│   ├─ curator.ts             # curate-for-gemma pipeline entry
│   ├─ security.ts            # wraps upstream skill-security-auditor
│   └─ repoMap.ts             # Aider RepoMap port (TS or Python subproc)
skills/                       # NEW — content, owned by C
├─ planner/
├─ code-editor/
├─ test-writer/
├─ debugger/
├─ refactor/
├─ explainer/
├─ verify/
└─ apply-patch/
vendored-skills/              # NEW — curated third-party, owned by C
└─ (generated by curate-for-gemma.py)
```

6. **Settings namespace agreement.** New settings follow the existing pattern:

```
gemmaChatExp.agent.enableTools         : boolean (default false — agent mode off)
gemmaChatExp.agent.permissionMode      : "approve-all" | "auto-safe" | "yolo"
gemmaChatExp.agent.maxIterations       : number (default 30)
gemmaChatExp.agent.enableGrammar       : boolean (default false)
gemmaChatExp.agent.grammarPath         : string

gemmaChatExp.skills.enabledDomains     : string[]
gemmaChatExp.skills.activePersona      : string
gemmaChatExp.skills.skillsDir          : string
gemmaChatExp.skills.routerEndpoint     : string (default "http://localhost:8767")

gemmaChatExp.editor.autoShowDiff       : boolean (default true)
gemmaChatExp.editor.feedDiagnostics    : boolean (default true)
```

7. **Decide on the router process architecture.** Recommendation: C spawns a Python subprocess on extension activation that runs FunctionGemma-270M via llama.cpp server bindings on port 8767. Lifecycle managed by C. Extension can run without the router (falls back to no-routing mode) if the subprocess fails.

---

## §4. Vertical A — Agent Core

### A.0 Scope

Turn `chatView.ts::sendMessage` — which currently just streams LLM output back to the webview — into a full agent loop that parses tool calls, dispatches them, feeds results back, and iterates until `finish` or context exhaustion. Add the infrastructure (grammars, compaction, trajectory logging) that makes this robust.

### A.1 What you own

**New files in `src/agent/`:**

- **`agent.ts`** — the main loop. Entry point: `runAgentTurn(message, ctx)`. Uses existing `gemmaClient::streamChat` for the model call. Parses tool calls from output. Calls `toolRegistry.dispatch` per call. Emits events via the existing webview protocol. Handles `finish` and iteration cap. Respects `signal: AbortSignal` from `chatView.cancel()`.
- **`toolRegistry.ts`** — in-memory map of registered tools. `registerTool`, `unregisterTool`, `dispatch(name, args, ctx)`. Enforces `requiresApproval` by emitting `approvalRequest` event and awaiting user response.
- **`grammar.ts`** — loads GBNF files, manages active grammar, emits it into `gemmaClient.streamChat` via a new optional parameter. Coordinates hot-swap when skills activate.
- **`compaction.ts`** — port §7.7 of the research doc. 5-stage strategy. Emits `compaction` events for UI feedback.
- **`trajectory.ts`** — SQLite schema from §A.6 of the previous delivery plan. Use `better-sqlite3` (sync, fast, no server). Log every turn. Exposes query API for Vertical B's history view.
- **`tools/` implementations** — each core tool in its own file. `editFile.ts` is the big one: port Aider's fault-tolerant cascade (research doc §1). `bash.ts` needs OS-specific shell detection and timeout enforcement.

**Changes to existing files:**

- **`chatView.ts`**: add a new path in `sendMessage` that, when `gemmaChatExp.agent.enableTools` is true, delegates to `agent.runAgentTurn` instead of the raw streaming loop. Keep the old path working for non-agent chat.
- **`gemmaClient.ts`**: add optional `grammar?: string` field to the `streamChat` options. Pass it through for OpenAI-compat (as `grammar` extension) and warn (don't fail) for `apiStyle=ollama`.
- **`types.ts`**: add tool call types, skill activation event types.
- **`package.json`**: add new settings (`gemmaChatExp.agent.*`) and new commands (`gemmaChatExp.toggleAgent`, `gemmaChatExp.openTrajectory`).

### A.2 What you don't own

- The webview (it already renders what you emit).
- Skill content or routing (you call `skills/router.ts`; you don't implement it).
- Any new UI components.

### A.3 Deliverables by week

| Week | Deliverable |
|---|---|
| **1** | Contracts locked. `toolRegistry.ts` + 4 core tools (readFile, writeFile, bash, finish) with mock handlers. Unit tests. |
| **2** | `agent.ts` loop working end-to-end with tool-less prompts (parses text-based tool-call syntax). Routed through `chatView.ts`. First demo: user asks "list files in src/", agent calls `listDir`, emits `toolCall`/`toolResult`, webview renders. |
| **3** | `editFile.ts` with the full Aider cascade. Port & validate against Cline's edit-failure test corpus. Add `grep.ts`, `listDir.ts`. |
| **4** | `grammar.ts` and GBNF integration (llama.cpp path). Test that grammar-constrained output eliminates malformed tool calls. Trajectory logging to SQLite. |
| **5** | `compaction.ts` implemented. Integration test on a long conversation that hits context limit. Emit `compaction` events that B renders. |
| **6** | `activateSkill` tool wired to C's skill loader. Dynamic tool registration works. Per-skill grammar hot-swap works. |
| **7+** | Polish: the 4 watchdog signals from `StreamResult` get acted on (auto-interrupt on repetition, etc.). LoRA hot-swap if the model serving supports it. |

### A.4 Mocking strategy

While B and C aren't ready:

- Mock C's `route()` to always return `{domain: null, skillName: null}`. Agent runs without skills, using the core tool set.
- Mock B's approval flow by auto-approving in dev builds (via a `DEV_AUTO_APPROVE` env var). Never ship this.
- Use the existing Output channel for all debugging. It's already wired.

### A.5 Files to read

- This repo: `src/chatView.ts`, `src/gemmaClient.ts`, `src/types.ts`, `media/chat.js::handlers`
- Research doc: §1 (Aider cascade), §5 (GBNF), §7 (agent loop), §14 (skill system), §22.4 (grammar generation)
- Upstream: `Aider/aider/coders/editblock_coder.py`, `Cline/src/core/task/Task.ts`

### A.6 Definition of done

- **MVP**: User types "fix the syntax error in tests/auth.test.ts" with agent mode on → agent reads file, identifies error, emits `approvalRequest` with diff, user approves, agent writes fix, emits `finish`. Zero crashes.
- **V1**: 30-turn conversations stable. Grammar mode on llama.cpp eliminates format errors. Trajectory SQLite queryable by B.
- **V2**: Compaction recovers 40%+ context on long sessions. Per-skill grammar and tool scoping work with C's skill system.

### A.7 Risks

- **Regression in non-agent chat.** Users who ignore agent mode must get exactly the old behavior. Guard the new path behind the `enableTools` setting; old path stays identical.
- **Tool call parsing fragility.** On Ollama (no grammar), model will emit malformed tool calls regularly. Solution: structured prompt + robust parser with fuzzy recovery + fall-through to "model meant X" interpretation. Log all parse failures to trajectory for later fine-tuning.
- **Aider cascade bugs.** Port with its existing test corpus. Don't reinvent the algorithm.

---

## §5. Vertical B — Editor & Artifact Integration

### B.0 Scope

Make VS Code actually aware of what the agent is doing in the workspace — show diffs before edits, feed lint errors back to the agent, watch for external file changes, render non-code artifacts (docs, slides, spreadsheets), browse session history, onboard new users. Note: **the chat panel itself is done.** Don't touch `chat.js` except to add new handlers for new message types from A.

### B.1 What you own

**New files in `src/editor/`:**

- **`diffPreview.ts`** — wraps `vscode.commands.executeCommand('vscode.diff', ...)`. Takes an edit (path, oldStr, newStr) and shows a preview diff in a tab. Returns when user accepts/rejects.
- **`diagnosticsReader.ts`** — reads `vscode.languages.getDiagnostics(uri)`. Feeds structured errors back to A's agent loop as tool results or context injection.
- **`fileWatcher.ts`** — `vscode.workspace.createFileSystemWatcher`. Notifies C to invalidate repo map and A to invalidate cached file reads when external edits happen.
- **`artifactPanel.ts`** — **new webview provider** for the artifact panel. This is the one place React is reasonable because rendering PDF/DOCX/XLSX previews is much simpler with libraries. Ship as a separate webview from the chat one; do not regress `chat.js`.
- **`historyView.ts`** — VS Code Tree View in a sidebar. Reads A's trajectory SQLite. Groups sessions by persona + domain + date.
- **`onboarding.ts`** — first-run walkthrough. Uses VS Code's new walkthrough API. Validates the user's Ollama/llama.cpp endpoint. Confirms model is loaded. Optionally installs the router subprocess for C.

**Changes to existing files:**

- **`extension.ts`**: register new commands, new view providers, new walkthroughs.
- **`chatView.ts`**: add handlers for new messages from A:
  - `skillActivation` / `skillDeactivation` → UI indicator in chat bubble
  - `compaction` → status bar notice
  - `artifactCreated` → opens artifact panel, highlights the new file
  - `modelWarning` → `systemNote` with warning kind
- **`media/chat.js`**: add corresponding handlers in the `handlers` object. Keep all safety bounds intact.
- **`media/chat.css`**: style new message types. Don't restructure existing rules.
- **`package.json`**: register artifact panel view contribution, history view contribution, walkthrough.

**Commands to add:**

- `gemmaChatExp.openArtifactPanel`
- `gemmaChatExp.openHistory`
- `gemmaChatExp.openSession` (takes session id)
- `gemmaChatExp.restoreFromCheckpoint` (V2)
- `gemmaChatExp.installSkill` (V2)

### B.2 What you don't own

- The agent loop.
- Skill content.
- Model inference.
- `chat.js` rewrites (extensions only).

### B.3 Deliverables by week

| Week | Deliverable |
|---|---|
| **1** | Contracts locked. Scaffold `src/editor/`. Pick React+Vite setup for artifact panel (Vite for the build; inline the bundle in the webview). |
| **2** | `diffPreview.ts` working — can show a diff from the command palette. Wire up approval modal so that when `approvalRequest.kind === 'edit'`, the rendered preview uses `vscode.diff`. |
| **3** | `diagnosticsReader.ts` wired into A via a `read_diagnostics` tool. `fileWatcher.ts` notifying both A (cache invalidate) and C (repo map invalidate). |
| **4** | Artifact panel webview renders markdown, images, PDF (via pdf.js). Watches `.agent/artifacts/{sessionId}/`. Opens automatically on `artifactCreated` event. |
| **5** | `historyView.ts` sidebar. Reads A's trajectory SQLite. Can open any session in replay mode (read-only reconstruction). |
| **6** | Artifact panel renders `.docx` (mammoth.js), `.xlsx` (SheetJS). Approval modal redesign with tabbed preview for multi-file edits. |
| **7** | Onboarding walkthrough: endpoint check, model check, permission mode, persona selection. |
| **8+** | Marketplace submission. Telemetry (opt-in). Keybinding polish. Accessibility pass. |

### B.4 Mocking strategy

While A and C aren't ready:

- Write a canned event script that replays realistic SSE events via a mock `AgentRunner`. Your UI work doesn't need real inference.
- Hand-create artifact files in `.agent/artifacts/test-session/` to develop the artifact panel against.
- Mock the router by always returning `null` — means skill activation events won't fire, but that's fine for UI development.

### B.5 Files to read

- This repo: `media/chat.js` (especially the `handlers` object and the safety bounds section), `src/chatView.ts::OutMsg`, `src/extension.ts`
- VS Code API: Tree View, Webview View, Walkthrough, File System Watcher
- Research doc: §31 (UI considerations), §B.6 (UI component inventory from previous delivery plan — some still applies)

### B.6 Definition of done

- **MVP**: Agent proposes a file edit → user sees vscode.diff preview → approves → file written. No workflow breaks.
- **V1**: Artifact panel renders 5+ formats. History view shows all past sessions. Diagnostics feed back cleanly.
- **V2**: Onboarding wizard gets a new user from install to first successful agent turn in < 3 minutes. Marketplace-published.

### B.7 Risks

- **Regressing `chat.js`.** Any PR that touches it gets the `[chat-js]` label and a required review from the engineer who's spent the most time in that file. Enforce the 11 invariants in a PR template checklist.
- **Artifact panel perf.** Large PPTX or PDF can hang a webview. Use workers; defer rendering until user opens.
- **VS Code marketplace review delays.** Submit the skeleton in Week 1 with a placeholder README. Iterate privately.

---

## §6. Vertical C — Skills & Knowledge Layer

### C.0 Scope

Same scope as the previous delivery plan's Vertical C, but reframed as in-process TypeScript modules (with one optional Python subprocess for router inference) rather than a separate HTTP service.

### C.1 What you own

**New files in `src/skills/`:**

- **`loader.ts`** — scans `skills/` (shipped) and `~/.config/gemma-agent/skills/` (user) and `.agent/skills/` (project). Parses SKILL.md YAML frontmatter. Keeps metadata in memory.
- **`router.ts`** — the public API per §2.3. Internally calls `routerBridge.ts`.
- **`routerBridge.ts`** — spawns and manages the Python subprocess that runs FunctionGemma-270M. Lifecycle: spawn on first request, keep alive, restart on crash, shut down on extension deactivate. Exposes `route(message) → RouteDecision` via stdin/stdout JSON-RPC.
- **`curator.ts`** — entry point for `npm run curate-skills`. Reads upstream skills (pinned git SHA of alirezarezvani/claude-skills), runs the 4-transformation pass (§22 of research), writes to `vendored-skills/`.
- **`security.ts`** — TypeScript wrapper around upstream skill-security-auditor.py. Runs on every curation and on every third-party install.
- **`repoMap.ts`** — Aider RepoMap port. Strong recommendation: spawn as a Python subprocess rather than reimplement in TS. Too many tree-sitter bindings to port.
- **`verify/`** — subdirectory with linter/typechecker/test-runner auto-detectors.

**Content in `skills/` and `vendored-skills/`:**

- Write 8 custom skills (planner, code-editor, test-writer, debugger, refactor, explainer, verify, apply-patch). Each is a SKILL.md + optional grammar.gbnf + optional scripts/.
- Curate ~20 from upstream. Total shipped: ~28. See §21 of research doc for the curation list.

**Changes to existing files:**

- **`extension.ts`**: register new commands (`gemmaChatExp.listSkills`, `gemmaChatExp.curateSkills`, `gemmaChatExp.installSkill`).
- **`package.json`**: `skills.enabledDomains`, `skills.activePersona` settings.

### C.2 What you don't own

- The agent loop.
- Any UI.
- Model inference for the main agent (only for the router model).

### C.3 Deliverables by week

| Week | Deliverable |
|---|---|
| **1** | Contracts locked. Frontmatter schema defined (§22.2 of research — extended from Anthropic spec). Set up Python env for router + security auditor. |
| **2** | `loader.ts` discovers skills from the shipped directory. Write the `planner` skill end-to-end. Register its bundled tools with A's mock registry. |
| **3** | `routerBridge.ts` — Python subprocess running FunctionGemma-270M, domain classifier only. Test routing accuracy on 100 handwritten queries (target: 85%+). |
| **4** | Second-stage skill selection. Hierarchical router complete. Curation pipeline `curator.ts` runs on pinned upstream SHA, emits curated skills. |
| **5** | Vendor 20 skills from upstream. Run all through `security.ts`. Total shipped: 28. |
| **6** | `repoMap.ts` (via Python subprocess). Wired into the agent loop so skill activations include relevant file context. |
| **7** | Integration against real A. End-to-end test: real Gemma + real router + real skills on 20 representative user requests. |
| **8** | Marketplace install flow. Security auditor as a blocking gate. Domain enable/disable user setting honored. |
| **9+** | Expand to general-purpose: curate marketing/product/finance domains. Add persona system. Build toward the 128-skill V2. |

### C.4 Mocking strategy

While A and B aren't ready:

- C's router can be tested standalone by calling `route()` with synthetic messages and asserting on the `RouteDecision`. No extension host required.
- Skill loading can be tested by pointing at fixture directories.
- Use the same mock `toolRegistry` as A; C registers tools, assertions check they were registered.

### C.5 Files to read

- Research doc: §11–14 (Skills overview), §19–26 (alirezarezvani integration), §29.3 (hierarchical routing), §30 (12-domain taxonomy)
- Upstream: `anthropics/skills` (reference SKILL.md structure), `alirezarezvani/claude-skills/SKILL-AUTHORING-STANDARD.md`, `scripts/convert.sh`
- Aider: `aider/repomap.py`

### C.6 Definition of done

- **MVP**: `route("fix the bug in auth.py")` → returns `{domain: "engineering", skillName: "debugger", confidence: >0.8}`. Skill loads. Agent uses it.
- **V1**: 28 shipped skills, 90%+ router accuracy on handwritten test set.
- **V2**: 128 shipped skills across 12 domains, persona system, community skill installation.

### C.7 Risks

- **Router subprocess lifecycle.** Users will close laptops, VS Code will crash, extensions will reload — the Python process can't leak or zombie. Use `child_process.spawn` with `stdio: ['pipe', 'pipe', 'pipe']`, kill on `onDidUnloadExtension`, reap orphans on startup.
- **FunctionGemma setup friction.** New users need a router model. Automate the download in onboarding (via B). If download fails, fall back to no-routing mode.
- **Upstream skill breakage.** Pin SHA. Run the full test suite of shipped skills on every upstream upgrade.

---

## §7. Integration cadence

Shorter than the previous plan because A and B share a process, so integration risks are localized.

### Week 1: Contract freeze
§2 contracts written as TypeScript types and locked. 4 contract tests exist in CI (all failing is fine). Each vertical's Week 1 deliverable includes a mock or placeholder for the other two.

### Week 3: First demo
Mid-first-month demo for the team. Each vertical shows its solo progress on real code. No integration required — just verify everyone's on track.

### Week 5: Integration spike day
All three engineers, one day. Goal: complete agent turn with a real skill routed by a real router executing real tools with real artifact output. Fix whatever breaks.

### Week 7: Public alpha
Ship to beta users. Known rough edges allowed. Collect real usage data.

### Week 10: Public beta
All three verticals at V1. Published to VS Code Marketplace.

### Week 12+: Phased expansion
Per §33 of research. Months 3–4: expand to general-purpose domains. Months 5+: per-domain LoRA fine-tuning. Months 6+: integrations (MCP for Gmail/Calendar/GitHub).

---

## §8. Team coordination

- **Daily 15-minute standup.** What shipped, what's blocked, what discoveries affect the others.
- **Async-first decisions.** Written in a shared channel, not meetings.
- **Weekly Friday demo.** Each engineer, 5 minutes, real work.
- **Shared issue tracker with `[A]` `[B]` `[C]` `[cross]` labels.** `[cross]` requires all three to triage.
- **One "plumbing day" per engineer per week.** Contract tests, CI polish, integration tests. Rotates.

---

## §9. Risk register (cross-vertical)

Updated for the new starting point:

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Regressing a safety invariant in `chat.js` | Medium | High | PR template with 11-invariant checklist; assigned reviewer for all `chat.js` PRs |
| Contract drift between A, B, C | Medium | High | Runnable contract tests in CI from Week 1 |
| Grammar on Ollama path breaks | High | Low | Prompt-engineered fallback; warn user to switch to llama.cpp for agent mode |
| Router subprocess reliability | Medium | High | Robust lifecycle management; graceful degradation to no-routing |
| VS Code marketplace review delays | Low | High | Skeleton submission in Week 1 |
| Aider cascade port has edge cases | High | Medium | Use Cline's edit-failure corpus as the test suite |
| Extension activation time regresses | Medium | Medium | Router subprocess is lazy-started; skills load lazily; existing activation time stays <500ms |
| Memory growth from trajectory logging | Low | Medium | SQLite WAL mode, periodic vacuum, cap history at 10k turns per session with rollover |
| User workspace has 50k+ files | Medium | Medium | Repo map has hard budget; truncate gracefully with warning |

---

## §10. What each engineer should take away

**Engineer A**: You're the least-visible vertical but the one the entire agent depends on. Your job is to turn a 270-line chat view into a rigorous agent loop without regressing the chat experience. Start narrow (4 tools, no grammar, no skills) and expand. Respect the existing architecture; the webview protocol already has slots for everything you'll emit.

**Engineer B**: You have less net-new work than the previous plan because the chat UI is done. Your biggest deliverables are the artifact panel (new webview, React OK), editor integration (VS Code API wrangling), and onboarding (the thing that determines whether anyone keeps using this tool). The safety invariants in `chat.js` are your inheritance — protect them.

**Engineer C**: You're the only vertical that's 100% greenfield. This is a blessing (no legacy) and a curse (you'll be the last to show visible progress). Your measurable win is router accuracy; track it weekly. The curation pipeline from upstream is your force multiplier — leverage it to get to 28 skills in 3 weeks of work rather than 3 months of writing.

---

## §11. One-sentence summary

**You start with a hardened chat-only VS Code extension (fork of `gemma-chat-experimental`), add an agent loop with tool calling and grammar support in-process (Vertical A), layer VS Code-native editor integration and an artifact panel on top (Vertical B), and build a skill + router + curation system that lets the agent specialize across domains via the progressive-disclosure pattern (Vertical C) — three engineers, ~10 weeks to public beta, with contracts locked in Week 1 to keep the parallelism honest.**
