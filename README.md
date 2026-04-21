# Gemma Chat (experimental)

Stripped-down fork of `Local VS Code Gemma extension`. Keeps **only the chat webview + the HTTP client that talks to Gemma/Ollama/OpenAI-compatible endpoints**. No tool calling, no pipeline, no planner, no invariants — this is the starting point for building a new experimental version.

## Layout

```
src/
  extension.ts      activate() — registers the webview + a handful of commands.
  chatView.ts       WebviewViewProvider. Receives 'send' from the webview,
                    calls streamChat(), forwards tokens back. That's it.
  gemmaClient.ts    HTTP client for Ollama NDJSON / OpenAI SSE / Ollama /generate.
                    Copied verbatim from the parent project; the protocol is
                    already battle-tested.
  log.ts            Output-channel logger (singleton, child('tag') for prefixes).
  humanErrors.ts    Translates raw error messages into user-friendly strings.
  types.ts          ChatMessage — the only shared type the fork needs.
media/
  chat.js           The bulletproof rewrite (hard-bounded DOM, error boundary,
                    memory tripwire, no per-token markdown reparse).
  chat.css          Matching minimal styles.
scripts/
  deploy.js         Compile + copy out/ + media/ + package.json into the
                    installed extension directory. `npm run deploy` then
                    reload VS Code to pick up changes.
```

## What's in and what's out

**In:** activate, webview registration, streaming chat loop, message history kept in RAM (no disk sessions), model/endpoint settings, command palette entries for open/new/stop/pickModel/showLogs/debugDump, minimal system-prompt support.

**Out:** tools, tool-call parser, planner, phases, orchestrator, invariants, sessions on disk, audit loop, file index, approvals, snapshots, pattern memory, compaction, slash commands, diff preview, @mentions, runs dashboard.

The webview protocol is preserved (same message shapes as the parent), so you can gradually re-introduce features without rewriting `chat.js`.

## Build + run

```
npm install
npm run compile       # one-shot
npm run deploy        # compile + copy into ~/.vscode/extensions/local.gemma-chat-experimental-*
```

Then Ctrl+Shift+P → `Developer: Reload Window`. The activity bar will have a new "Gemma Chat (experimental)" icon.

## First-run settings

Open VS Code settings and search for `gemmaChatExp`:

- `endpoint` — default `http://localhost:11434`.
- `apiStyle` — `ollama` (NDJSON chat), `ollama-generate` (NDJSON generate; use when PARSER directive is mangling chat), or `openai` (llama.cpp / LM Studio / vLLM / OpenAI gateway).
- `model` — default `gemma2:2b`. Run Command Palette → `Gemma Chat (experimental): Pick Model` to pull the live list from the server.
- `systemPrompt` — optional, prepended to every turn.
- `temperature`, `topP`, `numCtx` — standard sampling knobs.

## Debugging

- `Gemma Chat (experimental): Show Logs` — opens the Output channel.
- `Gemma Chat (experimental): Debug Dump` — prints environment + memory + hints.
- Every webview boot stage posts `[webview][boot:*]` lines via `webviewDebug` messages, so a crashing webview still leaves a trail.

## Extending

The contract between `chat.js` and `chatView.ts` is just postMessage. To add a feature:

1. Add a new outgoing message type in `chat.js` (e.g., post `{ type: 'runTool', ... }`).
2. Add a branch in `chatView.ts::handleInner` that does the work and posts replies.
3. Add a branch in `chat.js::handlers` to render whatever the server sends back.

Keep new state bounded and keep tool-call loops off the main thread — the parent project's memory-safety invariants in `chat.js` (hard DOM cap, error-burst gate, memory tripwire) were the hard-won part and are still in force here.
