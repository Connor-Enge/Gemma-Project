export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatMessage {
  role: Role;
  content: string;
  /** Wall-clock ms at creation. */
  createdAt?: number;
  /** Approximate token count (4-char heuristic). Populated by the caller when needed. */
  tokens?: number;
}
