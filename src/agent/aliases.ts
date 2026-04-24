// Canonical tool name + argument key resolution.
//
// Small local models — Gemma 4B in particular — pull tool names from training
// data that uses many naming conventions: `write_file`, `WriteFile`,
// `writefile`, `file_write`. Same problem for argument keys: `file_path`,
// `filename`, `text`, `body`. Without aliasing, every variant becomes a
// useless "Unknown tool" / "args must be ..." error that the model can rarely
// recover from.
//
// `resolveToolName` and `coerceArgs` are pure normalizers — they never look
// at the workspace, never throw. Caller is the agent loop; the alias map is
// closed over the static core tool catalog plus a small set of common
// synonyms observed in the wild.

const TOOL_NAME_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  // writeFile
  write_file: 'writeFile',
  writefile: 'writeFile',
  write: 'writeFile',
  create_file: 'writeFile',
  createfile: 'writeFile',
  newfile: 'writeFile',
  new_file: 'writeFile',
  save_file: 'writeFile',
  savefile: 'writeFile',
  // readFile
  read_file: 'readFile',
  readfile: 'readFile',
  open_file: 'readFile',
  openfile: 'readFile',
  cat: 'readFile',
  // editFile
  edit_file: 'editFile',
  editfile: 'editFile',
  apply_patch: 'editFile',
  applypatch: 'editFile',
  multi_edit: 'editFile',
  multiedit: 'editFile',
  search_replace: 'editFile',
  replace_in_file: 'editFile',
  // listDir
  list_dir: 'listDir',
  listdir: 'listDir',
  ls: 'listDir',
  list_directory: 'listDir',
  directory_list: 'listDir',
  // bash
  shell: 'bash',
  run_shell: 'bash',
  runshell: 'bash',
  exec: 'bash',
  execute: 'bash',
  run_command: 'bash',
  runcommand: 'bash',
  cmd: 'bash',
  // grep
  search: 'grep',
  ripgrep: 'grep',
  rg: 'grep',
  find_in_files: 'grep',
  // finish
  done: 'finish',
  end: 'finish',
  complete: 'finish',
  stop: 'finish',
  exit: 'finish',
  // activateSkill
  activate_skill: 'activateSkill',
  activateskill: 'activateSkill',
  use_skill: 'activateSkill'
});

/** Map a model-emitted tool name to a registered name, if possible.
 *  - Exact registered name wins.
 *  - Then alias map (case-insensitive, normalized to lowercase, dashes→underscores).
 *  - Otherwise returns the original input. */
export function resolveToolName(input: string, isRegistered: (name: string) => boolean): string {
  if (!input || typeof input !== 'string') return input;
  if (isRegistered(input)) return input;
  const key = input.toLowerCase().replace(/[-\s]+/g, '_');
  const alias = TOOL_NAME_ALIASES[key];
  if (alias && isRegistered(alias)) return alias;
  // Fall back to a case-insensitive scan over registered names.
  // E.g. model emits "WRITEFILE" → "writeFile".
  return input;
}

/** Per-tool argument key aliases. Only listed keys are coerced; unrecognized
 *  keys pass through untouched so tool-specific extras (timeoutMs, maxResults)
 *  are preserved. */
const ARG_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  writeFile: Object.freeze({
    file_path: 'path', filepath: 'path', filename: 'path', file: 'path', name: 'path', target: 'path',
    text: 'content', body: 'content', data: 'content', source: 'content', code: 'content', contents: 'content', file_contents: 'content', file_content: 'content'
  }),
  readFile: Object.freeze({
    file_path: 'path', filepath: 'path', filename: 'path', file: 'path', target: 'path'
  }),
  editFile: Object.freeze({
    file_path: 'path', filepath: 'path', filename: 'path', file: 'path', target: 'path',
    edit: 'edits', changes: 'edits', diffs: 'edits', patches: 'edits',
    // SEARCH/REPLACE per-edit aliases handled in coerceEditEntry below.
  }),
  listDir: Object.freeze({
    dir: 'path', directory: 'path', folder: 'path', target: 'path'
  }),
  bash: Object.freeze({
    cmd: 'command', shell: 'command', script: 'command', code: 'command', run: 'command'
  }),
  grep: Object.freeze({
    query: 'pattern', regex: 'pattern', search: 'pattern', needle: 'pattern',
    folder: 'path', dir: 'path', directory: 'path',
    case_insensitive: 'caseInsensitive', ignore_case: 'caseInsensitive', ignorecase: 'caseInsensitive', insensitive: 'caseInsensitive',
    max_results: 'maxResults', limit: 'maxResults', max: 'maxResults'
  }),
  finish: Object.freeze({
    message: 'summary', text: 'summary', reason: 'summary', result: 'summary'
  }),
  activateSkill: Object.freeze({
    skill: 'name', skill_name: 'name', skill_id: 'name', id: 'name', why: 'reason', rationale: 'reason'
  })
});

/** Normalize args for a given (canonical) tool name. Pure — never throws.
 *
 *  - Unwraps a single nested `{arguments: {...}}` / `{args: {...}}` /
 *    `{parameters: {...}}` envelope (a recurring small-model pathology).
 *  - Renames known aliased keys to their canonical form, preferring the
 *    canonical key if both are present.
 *  - Coerces editFile inner-edit shapes (`{find,replace}` → `{search,replace}`).
 */
export function coerceArgs(toolName: string, raw: unknown): unknown {
  let args = unwrapNestedEnvelope(raw);
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;

  const map = ARG_ALIASES[toolName];
  if (map) {
    args = renameKeys(args as Record<string, unknown>, map);
  }
  if (toolName === 'editFile') {
    args = coerceEditFileArgs(args as Record<string, unknown>);
  }
  return args;
}

/** If the value is `{arguments: X}` / `{args: X}` / `{parameters: X}` / `{input: X}`
 *  and the wrapper has nothing else, return X. Repeats up to 3 levels to handle
 *  the "nested arguments" pathology Gemma sometimes emits. */
function unwrapNestedEnvelope(value: unknown): unknown {
  let cur: unknown = value;
  for (let depth = 0; depth < 3; depth++) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return cur;
    const obj = cur as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length !== 1) return cur;
    const k = keys[0].toLowerCase();
    if (k === 'arguments' || k === 'args' || k === 'parameters' || k === 'input') {
      cur = obj[keys[0]];
      continue;
    }
    return cur;
  }
  return cur;
}

function renameKeys(
  args: Record<string, unknown>,
  map: Readonly<Record<string, string>>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    const lower = k.toLowerCase();
    const canonical = map[lower];
    if (canonical) {
      // If the canonical key is also present (in original args or already
      // emitted), drop the alias so canonical wins.
      if (canonical in out) continue;
      if (canonical in args && canonical !== k) continue;
      out[canonical] = v;
      continue;
    }
    out[k] = v;
  }
  return out;
}

function coerceEditFileArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...args };
  // Singular `edit: {...}` → `edits: [{...}]`.
  if (Array.isArray(out.edits)) {
    out.edits = out.edits.map(coerceEditEntry);
  } else if (out.edits && typeof out.edits === 'object') {
    out.edits = [coerceEditEntry(out.edits)];
  }
  return out;
}

function coerceEditEntry(e: unknown): unknown {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return e;
  const r = e as Record<string, unknown>;
  const out: Record<string, unknown> = { ...r };
  // Common synonyms for SEARCH/REPLACE.
  const searchAliases = ['find', 'old', 'old_text', 'oldtext', 'oldStr', 'old_str', 'before', 'from', 'pattern', 'match'];
  const replaceAliases = ['new', 'new_text', 'newtext', 'newStr', 'new_str', 'after', 'to', 'replacement', 'replace_with'];
  if (typeof out.search !== 'string') {
    for (const a of searchAliases) {
      if (typeof r[a] === 'string') { out.search = r[a]; delete out[a]; break; }
    }
  }
  if (typeof out.replace !== 'string') {
    for (const a of replaceAliases) {
      if (typeof r[a] === 'string') { out.replace = r[a]; delete out[a]; break; }
    }
  }
  return out;
}

// Test-only: exposed for unit tests that want to assert on the alias tables
// without re-deriving the keys.
export const _internals = Object.freeze({
  TOOL_NAME_ALIASES,
  ARG_ALIASES
});
