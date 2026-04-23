# Contracts

Locked inter-vertical interfaces for the three-vertical agent build. Sourced from §2 of `delivery-plan-three-verticals.md`. **Any change to a shape in this file requires consensus** — every vertical relies on these signatures.

Four contracts, numbered to match the delivery plan:
- §1 — Agent events (A emits through the webview protocol, B renders)
- §2 — Tool Registry (C registers, A dispatches)
- §3 — Router (C provides, A calls)
- §4 — Artifacts (C writes, B reads)

The webview protocol (§4 of `ARCHITECTURE.md`) is the transport for Contract §1. Never change an existing shape; only add new ones. When adding a new type, edit **both** sides: `chatView.ts::OutMsg` union AND `chat.js::handlers` object.

---

## §1 Agent events (A → B via webview protocol)

Existing shapes in `chatView.ts::OutMsg` — Vertical A just starts emitting them. B already renders or has the slot wired:

```typescript
| { type: 'toolCall'; id: string; name: string; args: object }
| { type: 'toolEvent'; kind: string; callId: string; chunk?: string; text?: string }
| { type: 'toolResult'; id: string; name: string; content: string; isError: boolean }
| { type: 'approvalRequest'; id: string; kind: string; summary: string; detail: string }
| { type: 'todos'; todos: Todo[] }
| { type: 'phaseStart'; name: string; index: number; total: number }
| { type: 'phaseEnd'; name: string; failed: boolean }
```

New shapes A adds and B renders:

```typescript
| { type: 'skillActivation'; name: string; source: string; reason: string }
| { type: 'skillDeactivation'; name: string }
| { type: 'compaction'; strategy: string; tokensReclaimed: number }
| { type: 'artifactCreated'; path: string; kind: string }
| { type: 'modelWarning'; text: string; kind: 'repetition' | 'oversized' | 'prose-only' }
```

---

## §2 Tool Registry (C registers, A dispatches)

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

Invariants:
- `TOOL_RESULT_MAX_CHARS = 8_000` — enforced by the agent, not the tool.
- `requiresApproval: true` tools MUST go through the `approvalRequest` event flow before `handler` is invoked.
- Tool names are globally unique; double-registration is an error.

---

## §3 Router (C provides, A calls)

In-process TypeScript function in `src/skills/router.ts`:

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

C's internal implementation may use a Python subprocess (FunctionGemma-270M). From A's perspective it is just a function. `route()` MUST resolve — fall back to `{domain: null, skillName: null, confidence: 0, reason: '...'}` on any internal failure.

---

## §4 Artifacts (C writes, B reads)

Filesystem-based, under the workspace root:

```
.agent/artifacts/{sessionId}/
  ├── manifest.json
  └── {timestamp}-{name}.{ext}
```

`manifest.json` shape:

```typescript
export interface ArtifactManifest {
  sessionId: string;
  artifacts: ArtifactEntry[];
}

export interface ArtifactEntry {
  path: string;         // relative to the session dir
  kind: string;         // MIME-ish, e.g. "document/docx"
  skill: string;        // name of the skill that produced it
  createdAt: string;    // ISO-8601
  previewText?: string; // optional first-paragraph teaser
}
```

Example:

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

Transport:
- C writes files and updates `manifest.json` atomically (write to `manifest.json.tmp`, rename).
- B watches via `vscode.workspace.createFileSystemWatcher` on `.agent/artifacts/**/manifest.json`.
- A emits `artifactCreated` events for real-time feedback (pathway distinct from the FS watcher; both are fine).

---

## Safety-invariant inheritance

Every vertical inherits the 11 safety invariants from §8 of `ARCHITECTURE.md` that protect `media/chat.js`. Notable bounds that contract authors must respect:

- `LOG_MAX_CHILDREN = 200`
- `STREAM_MAX_CHARS = 32_768`
- `MD_MAX_CHARS = 65_536`
- No markdown during stream
- `safe()` wrap on every listener
- `[boot:*]` telemetry on webview init

When adding a new `OutMsg` type, respect these — e.g., don't emit a shape whose handler would grow an unbounded DOM child list.
