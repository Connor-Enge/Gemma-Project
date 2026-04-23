---
name: journal-prompt
description: Generate a short, specific journaling prompt based on recent context or a stated theme.
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [journal, reflection, prompt, write about, introspection]
priority: low
source: upstream@v1.0.0
fine-tune-tag: journal-prompt-v1
---

# Journal prompt

One sharp question.

## Procedure
1. Take the user's theme or recent work context.
2. Pose one question that forces a concrete answer, not a platitude.
3. `finish`.

## Rules
- No multi-part prompts.
- Specifics beat generics: "What went wrong in yesterday's deploy?" beats
  "What could you have done better?"
