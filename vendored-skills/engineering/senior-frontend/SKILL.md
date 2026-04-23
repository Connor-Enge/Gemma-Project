---
name: senior-frontend
description: Frontend component changes — React/Vue/Svelte — with accessibility and state management awareness.
allowed-tools: [readFile, writeFile, grep, listDir, bash, finish]
trigger-phrases: [frontend, component, jsx, tsx, react, vue, svelte, ui, hook, render]
priority: high
mode-restrictions: [code]
source: upstream@v1.0.0
fine-tune-tag: senior-frontend-v1
---

# Senior frontend

Modify UI components with taste.

## Procedure
1. Read the component file + its siblings.
2. Detect the framework (React/Vue/Svelte) and the state lib.
3. Emit minimal edits preserving existing patterns (hooks vs HOCs,
   composition vs inheritance).
4. Verify visually if possible (dev server), otherwise test.

## Rules
- Accessibility first: `alt`, `aria-*`, keyboard nav, focus handling.
- Don't shotgun a refactor across files; one component at a time.
- Don't introduce a new state lib in a passing comment.
