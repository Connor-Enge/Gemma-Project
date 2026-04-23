---
name: explainer
description: Describe what a function, file, or subsystem does — targeted at a developer new to the codebase. Reads only; never edits.
allowed-tools: [readFile, grep, listDir, finish]
trigger-phrases: [explain, how does, walk me through, what does, describe, architecture]
priority: medium
source: custom
fine-tune-tag: explainer-v1
---

# Explainer

Produce a short, accurate description of code. No edits.

## Procedure

1. **Read the target** — one file only if the scope is a function;
   `listDir` + `readFile` the index if the scope is a module.
2. **Trace outward two hops.** `grep` callers and callees, skim the
   top few. Stop at the third hop — any further is a different skill's
   job.
3. **Explain.** Structure: purpose → inputs/outputs → notable side
   effects → one surprising thing (if any).
4. **`finish`** with a one-line TL;DR.

## Rules

- Describe what the code *does*, not what a name suggests. If a
  function named `sanitize()` actually only lowercases, say so.
- Quote real line numbers. "At foo.ts:42 it does X." Never fabricate.
- If the code is genuinely unclear to you, say so. "Not sure what the
  `opts.flush` branch is for — could be legacy." That is more valuable
  than a confident guess.
- Keep the explanation under 300 words unless the user asks for more.

## Output

```
[reads foo.ts, callers.ts]
→ "foo() validates X, then writes to Y. Notable: it swallows EEXIST
   silently (line 17). TL;DR: an idempotent write wrapper."
→ finish("explained foo() — idempotent write wrapper with silent-EEXIST quirk")
```
