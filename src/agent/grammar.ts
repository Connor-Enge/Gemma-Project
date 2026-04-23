// Grammar management — Week 4.
//
// GBNF grammar coordinator for the agent. Two responsibilities:
//  1. Provide the default tool-call grammar that constrains model output to
//     our <tool_call>...</tool_call> + valid-JSON-body shape.
//  2. Support user-supplied grammar files via `gemmaChatExp.agent.grammarPath`.
//
// The grammar is only honored when `apiStyle=openai` (llama.cpp accepts a
// `grammar` extension field). For Ollama the agent path emits a warning and
// continues with prompt engineering alone.

import * as fs from 'fs/promises';
import { listTools } from './toolRegistry';

/**
 * Default GBNF grammar constraining output to optional prose followed by
 * one-or-more <tool_call name="..."> blocks whose body must be a JSON object.
 *
 * Uses llama.cpp GBNF syntax. Kept deliberately permissive on the prose side
 * so the model can still narrate its reasoning.
 */
export const DEFAULT_TOOL_CALL_GRAMMAR = String.raw`
# Gemma Agent default tool-call grammar.
# Matches: optional prose + one-or-more <tool_call name="NAME">{json}</tool_call>
# with optional interleaved prose.

root       ::= segment+
segment    ::= prose | toolcall
prose      ::= [^<]+ | "<" [^/tool_call] [^<]*
toolcall   ::= "<tool_call name=\"" name "\">" ws object ws "</tool_call>"
name       ::= [a-zA-Z_] [a-zA-Z0-9_]*

# Minimal JSON — object / array / string / number / boolean / null.
object     ::= "{" ws ( member ( ws "," ws member )* )? ws "}"
member     ::= string ws ":" ws value
array      ::= "[" ws ( value ( ws "," ws value )* )? ws "]"
value      ::= object | array | string | number | boolean | null
string     ::= "\"" ( [^"\\\x00-\x1f] | "\\" escape )* "\""
escape     ::= ["\\/bfnrt] | "u" [0-9a-fA-F]{4}
number     ::= "-"? ( "0" | [1-9][0-9]* ) ( "." [0-9]+ )? ( [eE][+-]?[0-9]+ )?
boolean    ::= "true" | "false"
null       ::= "null"

ws         ::= [ \t\n\r]*
`.trim();

export interface GrammarContext {
  grammar: string | null;
  source: 'default' | 'user-file' | 'skill' | 'none';
  warning?: string;
}

/**
 * Resolve the active grammar for the current turn. Precedence:
 *   user-file (if `grammarPath` is set and readable)
 *   → default (if `enableGrammar`)
 *   → none.
 *
 * Callers filter by apiStyle before sending; this function is protocol-agnostic.
 */
export async function resolveGrammar(opts: {
  enableGrammar: boolean;
  grammarPath?: string;
}): Promise<GrammarContext> {
  if (!opts.enableGrammar) return { grammar: null, source: 'none' };
  if (opts.grammarPath && opts.grammarPath.trim()) {
    try {
      const body = await fs.readFile(opts.grammarPath, 'utf8');
      return { grammar: body, source: 'user-file' };
    } catch (e) {
      return {
        grammar: DEFAULT_TOOL_CALL_GRAMMAR,
        source: 'default',
        warning: `grammarPath "${opts.grammarPath}" could not be read: ${(e as Error).message}. Falling back to default.`
      };
    }
  }
  return { grammar: DEFAULT_TOOL_CALL_GRAMMAR, source: 'default' };
}

/**
 * Build a tool-restricted variant of the default grammar. Used when we want to
 * prevent the model from hallucinating tool names by only allowing names from
 * the current registry.
 */
export function buildToolRestrictedGrammar(toolNames: readonly string[] = listTools().map(t => t.name)): string {
  if (toolNames.length === 0) return DEFAULT_TOOL_CALL_GRAMMAR;
  const alternatives = toolNames.map(n => `"${escapeGbnfString(n)}"`).join(' | ');
  // Swap the `name` rule's alphabetic definition for a fixed alternative list.
  return DEFAULT_TOOL_CALL_GRAMMAR.replace(
    /^name\s*::=.*$/m,
    `name       ::= ${alternatives}`
  );
}

function escapeGbnfString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Coordinator that tracks the currently-active grammar. Used by the agent loop
 * so that per-skill grammars can be hot-swapped (Week 6) without rebuilding
 * resolution state on every turn.
 */
export class GrammarCoordinator {
  private active: GrammarContext = { grammar: null, source: 'none' };

  setActive(ctx: GrammarContext): void {
    this.active = ctx;
  }

  getActive(): GrammarContext {
    return this.active;
  }

  clear(): void {
    this.active = { grammar: null, source: 'none' };
  }
}

/** Module-level singleton — used by the activateSkill tool to hot-swap the
 *  grammar mid-session. The agent loop consults this before every stream call. */
export const defaultGrammarCoordinator = new GrammarCoordinator();
