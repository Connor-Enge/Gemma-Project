export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatMessage {
  role: Role;
  content: string;
  /** Wall-clock ms at creation. */
  createdAt?: number;
  /** Approximate token count (4-char heuristic). Populated by the caller when needed. */
  tokens?: number;
}

// Contract §1 — Agent events (A → B via webview protocol).
// See contracts.md §1. The canonical declaration lives here so the types are
// usable in test-land (no vscode import). chatView.ts re-exports OutMsg, which
// is the contract-specified import location per delivery plan §2.1.
// When adding a new variant, also mirror the handler in media/chat.js.

export interface Todo {
  id: string;
  text: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export type OutMsg =
  // Existing shapes (webview already handles or has slots for these):
  | { type: 'toolCall'; id: string; name: string; args: object }
  | { type: 'toolEvent'; kind: string; callId: string; chunk?: string; text?: string }
  | { type: 'toolResult'; id: string; name: string; content: string; isError: boolean }
  | { type: 'approvalRequest'; id: string; kind: string; summary: string; detail: string }
  | { type: 'todos'; todos: Todo[] }
  | { type: 'phaseStart'; name: string; index: number; total: number }
  | { type: 'phaseEnd'; name: string; failed: boolean }
  // New shapes added in the agent build:
  | { type: 'skillActivation'; name: string; source: string; reason: string }
  | { type: 'skillDeactivation'; name: string }
  | { type: 'compaction'; strategy: string; tokensReclaimed: number }
  | { type: 'artifactCreated'; path: string; kind: string }
  | { type: 'modelWarning'; text: string; kind: 'repetition' | 'oversized' | 'prose-only' };
