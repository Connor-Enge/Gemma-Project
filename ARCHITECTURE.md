# Gemma Chat (experimental) — what we have right now

A write-up of the current state of this fork so that future experimental work starts from a clear picture of what's in the box.

---

## 1. Purpose and scope

This is a **minimum-viable Gemma chat extension for VS Code**. It keeps the full, hardened chat webview from the parent project plus the HTTP client that streams from Gemma/Ollama/OpenAI-compatible endpoints. Everything else from the parent project — tools, planner, orchestrator, invariants, sessions on disk, audit loops, pattern memory, etc. — was intentionally left out.

The point of the fork is that the **webview is the tested-and-stable layer** and the **backend is a blank slate**. Extending it means adding backend message handlers without having to touch the UI.

---

## 2. Directory map

```
Gemma Chat Experimental/
├─ package.json              VS Code extension manifest.
├─ tsconfig.json             strict TS, ES2022, compile to out/.
├─ .gitignore
├─ README.md                 short quickstart + layout.
├─ ARCHITECTURE.md           this doc.
├─ src/
│  ├─ extension.ts           activate() + 6 commands. Registers the webview.
│  ├─ chatView.ts            WebviewViewProvider. Message dispatch. Streaming loop.
│  ├─ gemmaClient.ts         HTTP client. Streams Ollama NDJSON / OpenAI SSE / Ollama /generate.
│  ├─ log.ts                 Output-channel logger. child('tag') for prefixes.
│  ├─ humanErrors.ts         Translates raw errors ("ECONNREFUSED", "PARSER", etc.) to human lines.
│  └─ types.ts               Just ChatMessage. The only shared type the fork needs.
├─ media/
│  ├─ chat.js                The bulletproof webview JS. ~920 lines. Hard-bounded.
│  └─ chat.css               Matching minimal styles. ~680 lines.
├─ scripts/
│  └─ deploy.js              Compile + sync into ~/.vscode/extensions/.
└─ out/                      tsc output (gitignored). extension.js is the entrypoint.
```

Total source = ~1800 lines (TypeScript + CSS + JS). The parent project was ~15k lines.

---

## 3. Runtime architecture

### Processes involved

```
┌──────────────────────────────────────────────────────────────────┐
│  VS Code window                                                  │
│                                                                  │
│  ┌─────────────────────┐       ┌───────────────────────────┐     │
│  │  extension host     │◀─────▶│  webview renderer         │     │
│  │  (Node.js process)  │       │  (Chromium iframe)        │     │
│  │                     │       │                           │     │
│  │  extension.ts       │       │  chat.js / chat.css       │     │
│  │  chatView.ts        │       │                           │     │
│  │  gemmaClient.ts     │       │                           │     │
│  └──────────┬──────────┘       └───────────────────────────┘     │
│             │                                                    │
└─────────────┼────────────────────────────────────────────────────┘
              │
              ▼
       ┌─────────────┐
       │  Ollama /   │    HTTP (NDJSON or SSE)
       │  llama.cpp  │
       │  / vLLM     │
       └─────────────┘
```

**Extension host** runs your TypeScript. **Webview renderer** is a separate Chromium process that loads `chat.js` and `chat.css`. They communicate by `postMessage`. Neither side can call the other's functions directly — everything is serialized JSON over an IPC channel.

### Message flow: user types, sees response

1. User types text in `<textarea id="input">`, hits Enter.
2. `chat.js::send()` posts `{ type: 'send', text }` to extension host.
3. `chatView.ts::handleInner('send')` calls `sendMessage(text)`:
   - Appends a `user` ChatMessage to in-memory history.
   - Posts `{ type: 'userMessage', text }` back to the webview (UI echoes the bubble).
   - Posts `{ type: 'assistantStart' }`.
   - Calls `streamChat(...)` with an AbortController.
4. `gemmaClient.ts::streamChat()` opens an HTTP stream:
   - For `ollama`: POSTs to `/api/chat` and reads NDJSON.
   - For `ollama-generate`: POSTs to `/api/generate` and reads NDJSON.
   - For `openai`: POSTs to `/v1/chat/completions` with `stream: true` and reads SSE.
5. For each incoming token the client calls `opts.onToken(t)` which in chatView's closure posts `{ type: 'assistantToken', text: t }` to the webview.
6. `chat.js::streamToken()` appends to a bounded buffer and writes it to a single `<pre class="stream-pre">` element once per animation frame (no markdown parsing during the stream).
7. When the HTTP stream closes, streamChat resolves. chatView appends the final assistant ChatMessage and posts `{ type: 'assistantEnd', text: result.text }`.
8. `chat.js::endStream()` replaces the stream `<pre>` with rendered markdown (one parse, one DOM swap).
9. chatView posts `{ type: 'done' }`. Webview hides the status bar.

Stop button: `chat.js::stopBtn` → `{ type: 'cancel' }` → `chatView.cancel()` → `abortController.abort()` → the HTTP request aborts → streamChat rejects → catch block posts `systemNote: 'Cancelled.'`.

---

## 4. Webview protocol (the contract)

Kept in lock-step between `chatView.ts::InMsg` and `chat.js::handlers`. Adding a new message type means editing both.

### Webview → extension host

| type | payload | used for |
|---|---|---|
| `ready` | — | webview boot complete; host replies with full state |
| `send` | `{ text: string }` | user pressed Enter |
| `cancel` | — | user pressed Stop |
| `newSession` | — | user pressed New |
| `pickModel` | — | user clicked the model pill |
| `pickSession` | — | no-op in this fork |
| `openSettings` | — | user clicked the gear |
| `toggleApproval` | — | no-op in this fork |
| `regenerate` | — | user clicked "regen" on an assistant bubble |
| `editMessage` | `{ index, prevText? }` | no-op in this fork |
| `mentionQuery` | `{ query, id }` | no-op (replies with empty `mentionResults`) |
| `openFile` | `{ path, line?, column? }` | delegated click on a `.file-link` inside a rendered result |
| `webviewDebug` | `{ stage, detail?, t? }` | boot-path telemetry → extension Output channel |
| `webviewError` | `{ label?, message?, stack? }` | webview-side exception → extension Output channel |

### Extension host → webview

| type | payload | used for |
|---|---|---|
| `state` | `{ slashCommands, config, session, messages }` | full rehydrate after ready / new session / session switch |
| `prefill` | `{ text }` | not used in this fork |
| `userMessage` | `{ text }` | echo the user's turn |
| `assistantStart` | — | create the streaming bubble |
| `assistantToken` | `{ text }` | append to stream buffer |
| `assistantEnd` | `{ text }` | finalize with rendered markdown |
| `toolCall` | `{ id, name, args }` | not emitted by this fork (tool-less) |
| `toolEvent` | `{ kind, callId, chunk?, text? }` | not emitted by this fork |
| `toolResult` | `{ id, name, content, isError }` | not emitted by this fork |
| `approvalRequest` | `{ id, kind, summary, detail }` | not emitted by this fork |
| `todos` | `{ todos: [] }` | not emitted by this fork |
| `error` | `{ text }` | banner + red status bubble |
| `systemNote` | `{ text, kind? }` | inline info/warning/route tag |
| `routeNote` | `{ text }` | inline italic route explanation |
| `statusOverride` | `{ text }` | change status-bar text without changing phase |
| `urlReady` | `{ url }` | inline "App running at …" line |
| `phaseStart` | `{ name, index, total }` | inline phase heading (not emitted here) |
| `phaseEnd` | `{ name, failed }` | inline (silent in this fork) |
| `mentionResults` | `{ id, files }` | empty `files` — kept so the webview's @-menu doesn't hang |
| `done` | — | hide the status bar |

Everything the tool-based parent project emits is in this table so the webview stays forward-compatible: if you add tool calling back, the webview already knows how to render it.

---

## 5. Configuration surface

All under the `gemmaChatExp` namespace. VS Code settings → search "Gemma Chat".

| setting | default | purpose |
|---|---|---|
| `endpoint` | `http://localhost:11434` | server base URL |
| `apiStyle` | `ollama` | `ollama` / `ollama-generate` / `openai` |
| `apiKey` | `""` | bearer token for OpenAI-compatible endpoints |
| `model` | `gemma2:2b` | model name |
| `temperature` | `0.7` | sampling |
| `topP` | `0.9` | sampling |
| `numCtx` | `8192` | context window |
| `systemPrompt` | `""` | prepended to every turn if non-empty |

`apiStyle=ollama-generate` exists because some Ollama Modelfiles have a `PARSER` directive that mangles chat-endpoint output. `/generate` bypasses that.

---

## 6. Commands

Contributed via `package.json::contributes.commands`. Reachable from the command palette.

| command | does |
|---|---|
| `gemmaChatExp.openChat` | focus the activity-bar view |
| `gemmaChatExp.newSession` | clear in-memory history |
| `gemmaChatExp.stop` | abort any streaming request |
| `gemmaChatExp.pickModel` | live-fetch model list from the server, update the `model` setting |
| `gemmaChatExp.showLogs` | open the Output channel |
| `gemmaChatExp.debugDump` | dump env + memory + hints into the Output channel |

---

## 7. State model

All state is **in-memory**. There is no disk session store, no ledger, no snapshot system.

On the extension-host side (`chatView.ts`):
- `messages: ChatMessage[]` — the full conversation history.
- `abortController: AbortController | null` — the current in-flight HTTP request (if any).
- `sessionTitle: string` — the header label.

On the webview side (`chat.js`):
- A bounded DOM (hard cap 200 children in `#log`, trim to 160 after prune).
- `toolCards` lookup (bounded, swept on prune).
- `streamBuffer` (cap 32 KB, head+tail truncation above).
- `pendingApproval`, `pendingMention` — at most one each.

Reloading the webview (or closing/reopening VS Code) clears everything. This is intentional for the experimental fork — bring your own persistence layer when you need it.

---

## 8. Safety invariants preserved from the parent project

These are the hard-won bits that kept the parent webview from OOM-crashing the VS Code window. They're all still in force in [`media/chat.js`](media/chat.js).

1. **`LOG_MAX_CHILDREN = 200`** — absolute ceiling on `#log` direct children. `hardPruneLog()` runs after every incoming message regardless of type.
2. **`STREAM_MAX_CHARS = 32_768`** — assistant stream buffer; head+tail truncated beyond.
3. **`MD_MAX_CHARS = 65_536`** — input cap for the markdown renderer (ReDoS protection).
4. **`TOOL_RESULT_MAX_CHARS = 8_000`** — per-tool output; head+tail truncated.
5. **`SHELL_LIVE_MAX_CHARS = 24_000`** — streaming shell pane, tail-only.
6. **`ERROR_BURST_LIMIT = 3/sec`** — error reporter drops silently past 3/sec so a render loop that keeps throwing can't cascade into memory exhaustion via its own banners.
7. **`MEMORY_TRIP_RATIO = 0.80`** — `performance.memory` based tripwire that nukes runtime state if heap is near its limit. Prevents the renderer OOM that took the parent VS Code window down on several occasions.
8. **Idle has zero work.** No `setInterval`, no self-perpetuating `requestAnimationFrame`. Every timer is one-shot with explicit cleanup. When no events arrive and no user input happens, the webview does nothing.
9. **Streaming doesn't parse markdown per frame.** A single `<pre>` element whose `textContent` is overwritten per animation frame during stream; markdown parses once on `assistantEnd`. This was the single biggest memory/CPU win.
10. **Every event listener wrapped in `safe()`** so one exception can't freeze the dispatcher.
11. **Webview boot posts `[boot:*]` stages** to the extension host (`webviewDebug` messages) so a crash before any UI renders still leaves a trail in the Output channel.

When adding features, **keep these intact**. Every bound is there because losing it once cost a real debugging session.

---

## 9. The HTTP client (`gemmaClient.ts`)

Three protocols. All the callsites use the same `streamChat(opts)` signature.

```ts
streamChat({
  endpoint, apiStyle, apiKey?, model,
  temperature, topP, numCtx,
  messages: ChatMessage[],
  signal: AbortSignal,
  onToken: (t: string) => void,
}) → Promise<StreamResult>
```

`StreamResult` carries `{ text, inputTokens?, outputTokens?, timedOut?, proseOnly?, oversized?, repetition? }`. The last three fields are signals from the parent project's stream watchdog (detects catastrophic generations mid-stream). They're still populated here but this fork doesn't act on them — the callsite in `chatView.ts::sendMessage` just looks at `text`. If you ever bring back tool-call detection or streaming interventions, those signals are already computed.

The wire logger at the top of the file is pluggable. `extension.ts::activate()` wires it into the Output channel so every POST body, every raw chunk, every timeout shows up under `Gemma Chat (experimental)` when `showLogs` is open.

---

## 10. Error surfaces

Three error paths, all converge in the Output channel.

### Extension-host exceptions

- `process.on('uncaughtException')` and `process.on('unhandledRejection')` in [`extension.ts`](src/extension.ts). Any thrown error anywhere in the host is logged.
- `chatView.ts::handle()` wraps every incoming message dispatch in try/catch. An exception in one handler posts `error`/`done` to the webview and logs full stack to the Output channel.
- `streamChat` failures in `sendMessage` are caught and routed to `humanize()` for a human-readable message.

### Webview-side exceptions

- `window.addEventListener('error' / 'unhandledrejection')` in [`chat.js`](media/chat.js). The handler posts `webviewError` to the host (so it shows up in the Output channel) AND adds a banner in the chat (rate-limited).
- Every critical callback (event listeners, rAF, setTimeout) is wrapped in `safe()`.
- Boot-time stages post `webviewDebug` messages so you can tell WHICH line of init failed if the UI never appears.

### Reaching the logs

- Command Palette → **Gemma Chat (experimental): Show Logs**.
- Command Palette → **Gemma Chat (experimental): Debug Dump** (forces the log visible and prints environment + memory info).
- VS Code's own logs: `%APPDATA%\Code\logs\<timestamp>\window<N>\exthost\output_logging_<timestamp>\1-Gemma Chat (experimental).log` (persists across sessions).

---

## 11. What's intentionally missing

Features from the parent project that are NOT present here:

- Tool calling of any kind (no `write_file`, no `run_shell`, nothing).
- Planner / pipeline / phases / steps / orchestrator.
- Invariants engine and exit-gate.
- Session persistence on disk.
- Audit loop, pattern memory, snapshots, ledger.
- Approval flow.
- Slash commands.
- File index / @-mentions (the UI elements exist but replies are empty).
- Diff preview.
- Rich per-tool renderers (git-diff colouring, outlines, test banners, etc.).
- Planner tab, tabs in general.
- Runs dashboard / runStateReducer.
- Subagent nested threads.
- Context compaction.
- Editor-selection auto-include.

The webview protocol still has the message shapes for most of these (e.g., `toolCall`, `approvalRequest`, `phaseStart`). That's on purpose: when you want to add one, you don't have to touch the frontend — just start emitting the message type.

---

## 12. Build, deploy, iterate

```
# one-time
npm install

# every time you change code
npm run deploy
# then: Developer: Reload Window
```

`deploy.js` does:
1. `tsc -p .` → writes `out/`.
2. Finds `~/.vscode/extensions/local.gemma-chat-experimental-*` (the installed copy).
3. Wipes `installed/out` and `installed/media`.
4. Copies fresh `out/` + `media/` + `package.json` + writes a `.deploy.timestamp`.

**Why this matters:** VS Code loads the installed copy, not the source repo. Forgetting `npm run deploy` = testing old code. The parent project's history of "the extension won't pick up my changes" was 100% this trap.

---

## 13. Extending — common patterns

### Add a new setting

1. Add it to `package.json::contributes.configuration.properties` with `gemmaChatExp.yourSetting`.
2. Read it in `chatView.ts` via `vscode.workspace.getConfiguration('gemmaChatExp').get('yourSetting')`.
3. `npm run deploy`.

### Add a new command

1. Add to `package.json::contributes.commands`.
2. Register in `extension.ts::activate()` via `reg('gemmaChatExp.yourCmd', () => { ... })`.

### Add a new webview → extension message

1. In `chat.js`, post it: `vscode.postMessage({ type: 'yourType', ...payload })`.
2. In `chatView.ts`, extend the `InMsg` union and add a branch in `handleInner`.

### Add a new extension → webview message

1. In `chatView.ts`, post it: `this.post({ type: 'yourType', ...payload })`.
2. In `chat.js`, add an entry to the `handlers` object. Remember: `hardPruneLog` will run after your handler returns, so any DOM you append is subject to the log cap.

### Bring back tool calling

The parent project's `agent.ts::tryParseToolCall`, `tools.ts`, and the schema validator are drop-in. The steps:

1. Copy `agent.ts`, `tools.ts`, `tools/*` from the parent.
2. Replace `chatView.ts::sendMessage` streaming body with `runAgent(...)` which calls `streamChat` in a loop, parses tool_calls, executes them, feeds results back.
3. Post `toolCall`, `toolEvent`, `toolResult` messages as the parent does. The webview already renders them.
4. Plug in the invariants engine later if you want the exit gate.

Don't bring in the whole orchestrator / pipeline / planner all at once. Start with single-turn tool calling; each layer above that is optional and was a distinct source of debugging pain in the parent project.

---

## 14. Known limitations of the current state

- **No disk persistence**: closing VS Code loses your chat history. Intentional for the fork; add a `SessionManager` when you need it.
- **No token-accurate context management**: we approximate with a 4-chars-per-token heuristic. For long conversations you'll blow past the model's context before the token bar turns red.
- **`regenerate` drops the last assistant message and re-sends the last user message**. If the user had edited mid-conversation, this isn't quite right; good enough for now.
- **No @mention completion**. The UI wiring is there (the menu pops, posts `mentionQuery`), but the host replies with an empty `files` list.
- **No streaming markdown during generation**. Intentional for performance; the buffer is plain text until `assistantEnd` flips it to rendered markdown.
- **`ChatViewProvider` is a singleton**. Only one chat at a time.

---

## 15. File-level line counts (as of this write-up)

```
media/chat.js              924 lines   bulletproof webview; do not regress the hard bounds
media/chat.css             683 lines   minimal styles
src/chatView.ts            ~270 lines  webview provider + streaming loop
src/extension.ts            ~90 lines  activate + commands
src/gemmaClient.ts         720 lines   HTTP client (three protocols)
src/log.ts                  60 lines
src/humanErrors.ts         129 lines
src/types.ts                10 lines
scripts/deploy.js          139 lines
```

Grand total ≈ 3,000 lines including CSS. Everything else in this repo is generated (`out/`) or configuration (`package.json`, `tsconfig.json`).

---

## 16. One-sentence summary

**You have a chat-only VS Code extension where the webview is battle-tested and memory-safe, the HTTP client speaks three different streaming protocols, and the backend is a 200-line shim you can rewrite or extend without touching the UI.**
