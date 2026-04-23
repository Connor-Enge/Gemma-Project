---
name: code-editor
description: Apply small, targeted edits to source files. Reads before writing, emits approvalRequest on every write, respects the Aider cascade.
allowed-tools: [readFile, writeFile, grep, listDir, finish]
trigger-phrases: [edit, change, update, modify, patch, tweak, rewrite, fix, implement]
priority: high
mode-restrictions: [code]
source: custom
fine-tune-tag: code-editor-v1
---

# Code editor

Apply one edit at a time. Minimize blast radius.

## Procedure

1. **Locate.** `grep` for the symbol or line to change; `readFile` the
   result. Never edit a file you have not read in this turn.
2. **Propose a single edit.** Compute the exact new content. Keep the
   diff minimum — preserve indentation, trailing newlines, surrounding
   whitespace.
3. **Emit an `approvalRequest`** with the diff as `detail` (unified
   format, 3 lines of context). Wait for approval before `writeFile`.
4. **Verify.** `readFile` again, confirm the change landed, then
   `finish` with the changed path.

## Rules

- One file per turn unless the user explicitly asks for a multi-file
  change. If they do, queue the rest as todos for the next turn.
- Never delete files without explicit user consent.
- If `readFile` surfaces unfamiliar code, do not guess — ask or fall
  back to `planner`.
- On any error (disk, permission, malformed path), report and stop.
  Do not retry destructively.

## Output shape

```
[reads file] → [emits approvalRequest: diff] → [writes on approve]
→ finish("edited path/to/file.ts: 3 additions, 1 deletion")
```
