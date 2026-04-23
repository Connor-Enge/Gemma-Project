# Gemma Agent

Local-first coding agent for VS Code. Chat + tool calling + skills, built on Gemma (Ollama / llama.cpp / OpenAI-compatible).

All inference runs on your machine. No cloud calls.

## Features

- **Chat** with a hardened webview (11 safety invariants — memory-bounded, no unbounded DOM growth, no regex over unbounded input).
- **Agent mode** with tool calling, iteration, approval flow, and optional GBNF grammar enforcement (llama.cpp).
- **Editor integration** — `vscode.diff` previews before every edit, VS Code diagnostics fed back to the agent, live workspace file watch.
- **Artifact panel** renders generated markdown, images, DOCX (via mammoth), and XLSX (via SheetJS) inline.
- **Session history** — browse prior conversations grouped by persona + domain + date, open any session in read-only replay.
- **Skills & router** — domain-classified progressive disclosure. Ships with 28 curated skills (core + vendored).

## Requirements

- **VS Code** 1.85 or newer.
- A locally running inference server: Ollama, llama.cpp (`server`), LM Studio, vLLM, or any OpenAI-compatible endpoint.
- Recommended model: `gemma3:4b` or `gemma3:12b`.

## Getting started

1. Install the extension.
2. Run **Gemma Chat (experimental): Onboarding** from the command palette — it verifies your endpoint, picks a model, sets a permission mode, and optionally a persona.
3. Open the Gemma sidebar and start chatting.
4. Toggle **Agent Mode** via the `gemmaChatExp.agent.enableTools` setting (or the *Toggle Agent Mode* command) to let the model call tools.

## Key settings

| Setting                               | Default                   | Notes |
|---------------------------------------|---------------------------|-------|
| `gemmaChatExp.endpoint`               | `http://localhost:11434`  | Your inference server. |
| `gemmaChatExp.apiStyle`               | `ollama`                  | `ollama`, `ollama-generate`, or `openai`. |
| `gemmaChatExp.model`                  | `gemma4:e4b`              | Pick via `Onboarding: Check Model`. |
| `gemmaChatExp.agent.enableTools`      | `false`                   | Enable agent mode. |
| `gemmaChatExp.agent.permissionMode`   | `approve-all`             | `approve-all`, `auto-safe`, or `yolo`. |
| `gemmaChatExp.agent.enableGrammar`    | `false`                   | Requires `apiStyle=openai` on llama.cpp. |
| `gemmaChatExp.editor.autoShowDiff`    | `true`                    | Auto-open `vscode.diff` before edit approvals. |
| `gemmaChatExp.editor.feedDiagnostics` | `true`                    | Feed lint/typecheck errors back into tool results. |
| `gemmaChatExp.telemetry.enabled`      | `false`                   | **Opt-in only.** Local event log, never sent anywhere. |

## Privacy

No telemetry is emitted by default. If you set `gemmaChatExp.telemetry.enabled` to `true`, events are appended to `.agent/telemetry.log` in the workspace and never leave your machine.

## Development

- `npm run compile` — build once.
- `npm run watch` — incremental TypeScript.
- `npm run deploy` — the canonical dev install (see `scripts/deploy.js`). After deploy: **Developer: Reload Window** in the target VS Code instance.
- `npm run test` — contract tests + unit tests via node:test.

## Architecture

Three-vertical build — see `delivery-plan-three-verticals.md` and `contracts.md`. The chat webview (`media/chat.js`) is frozen under 11 safety invariants; new UI lives in separate webviews (artifact panel) or native VS Code views (history).

## License

MIT.
