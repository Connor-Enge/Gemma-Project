---
name: apply-patch
description: Apply a unified-diff patch verbatim. Parses the hunks, verifies context lines match, then writes. No interpretation — fails if context drifts.
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [patch, diff, apply this, hunk, unified diff]
priority: medium
mode-restrictions: [code]
source: custom
fine-tune-tag: apply-patch-v1
---

# Apply patch

Mechanical application of a unified diff. Zero creative interpretation.

## Procedure

1. **Parse the patch.** Split into per-file hunks. Each hunk has
   `@@ -old,n +new,m @@` + ` `/`-`/`+` lines.
2. **For each file in the patch:**
   a. `readFile` to get current contents.
   b. For each hunk, locate the context window (the `@@` line numbers
      are hints, not authoritative — search for the first ` ` / `-`
      lines to anchor).
   c. If context lines don't match, abort the whole patch and report
      exactly where it diverged.
   d. Compute the new content; keep it in memory.
3. **After every hunk matches:** emit one `approvalRequest` per file
   containing the final diff, and `writeFile` on approve.
4. **`finish`** with file count and hunk count.

## Rules

- Patches are all-or-nothing. If any hunk fails, apply none.
- Never fuzzy-match. Context mismatch = hard abort. The correct fix for
  a drifted patch is to regenerate the patch, not to guess.
- Preserve trailing newlines exactly. `writeFile` does not trim.
- Do not modify filenames. A patch touching `a.ts` must not silently
  write to `a.new.ts`.

## Output

```
[parses patch: 2 files, 3 hunks]
→ [readFile a.ts] → [readFile b.ts]
→ [verifies all 3 hunks match]
→ [emits approvalRequest × 2, writeFile × 2 on approve]
→ finish("applied 3 hunks across 2 files")
```
