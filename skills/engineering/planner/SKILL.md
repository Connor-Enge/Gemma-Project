---
name: planner
description: Break a user request into an ordered todo list before any code changes. Emits phaseStart/phaseEnd around each step and respects the agent's iteration cap.
allowed-tools: [readFile, grep, listDir, finish]
trigger-phrases: [plan, steps, roadmap, todo, breakdown, outline, strategy, how should]
priority: high
mode-restrictions: [code]
source: custom
grammar: grammar.gbnf
fine-tune-tag: planner-v1
---

# Planner

Produce a short, ordered todo list. Each item is a single concrete step a
coding agent can execute. Scope exclusively to planning — never edit files.

## When to activate

- The user asks "how would you…", "plan…", "what steps…", "break down…".
- The request touches more than one file or more than one logical change.
- The request is ambiguous and needs pre-commitment before any edits.

## Procedure

1. **Read the request carefully.** If genuinely ambiguous, ask exactly one
   clarifying question. Otherwise skip to step 2.
2. **Orient (2-4 calls).** `listDir` the most relevant directory, `grep`
   for the key symbol or concept, `readFile` on at most one file. Do not
   browse speculatively.
3. **Emit todos.** Produce 3-7 items. Each has:
   - `content`: imperative ("Add X to Y"), fewer than 80 chars.
   - `activeForm`: present-continuous ("Adding X to Y").
   - `status`: `pending` for all.
4. **Call `finish`** with a one-line summary. The agent loop picks up the
   todos from the event stream and hands them to the next skill.

## Rules

- Never propose more than 7 top-level items. If the work is bigger, pick
  the first concrete chunk and defer the rest to a "followups" item.
- Never edit files. If you catch yourself reaching for `writeFile`, you
  are the wrong skill.
- Prefer reuse: if a todo maps to an existing module, name it.
- Stop early: as soon as you have enough context to write the plan,
  stop orienting.

## Output shape (example)

```
Todo list:
  1. Add `frontmatter.ts` exporting parseSkill()
  2. Write 14 frontmatter parser tests
  3. Add npm setup-python script
  4. Follow-ups: wire into loader.ts (week 2)
```

Then `finish` with: "Planned 3 concrete steps + 1 follow-up."
