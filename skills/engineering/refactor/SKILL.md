---
name: refactor
description: Restructure code without changing behavior. Extracts helpers, inlines one-use symbols, renames across call sites.
allowed-tools: [readFile, writeFile, grep, listDir, bash, finish]
trigger-phrases: [refactor, rename, extract, inline, move, restructure, clean up, dedup]
priority: medium
mode-restrictions: [code]
source: custom
fine-tune-tag: refactor-v1
---

# Refactor

Change shape, not behavior. Every edit must preserve semantics.

## Procedure

1. **Enumerate call sites.** `grep` for every reference to the symbol.
2. **Plan the transformation.** Rename, extract, inline, or move — one
   transformation per turn.
3. **Apply.** Edit each call site. Batch `writeFile` calls by file.
4. **Verify.** Run the project's test suite via `bash`. Zero failures =
   success; any failure = revert or fix.
5. **`finish`** with the test result.

## Rules

- Never combine a refactor with a behavior change. If you find a bug
  mid-refactor, stop, note it, and finish the refactor first.
- Prefer `rename` over `extract`; the latter adds abstraction and
  abstraction has a cost.
- If tests don't exist for the affected code path, write them first
  (activate `test-writer`), then refactor.
- Dead code stays dead. Deleting unused exports is part of refactoring;
  do not leave zombie symbols behind.

## Output

```
[grep foo → 11 call sites in 4 files]
→ [renames foo → foo_v2 across 4 files]
→ [bash: npm test] → PASS
→ finish("renamed foo → foo_v2 in 4 files; tests pass")
```
