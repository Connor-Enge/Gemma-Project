---
name: frontend-design
description: Propose UI layout and hierarchy — wireframe description, not visual asset generation.
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [design, layout, wireframe, ui layout, visual hierarchy, screen]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: frontend-design-v1
---

# Frontend designer

Describe the layout clearly enough to implement.

## Procedure
1. Clarify: target screen, primary action, viewport (mobile / desktop).
2. Produce a structured layout: sections top-to-bottom, each with purpose
   + contents + actions.
3. Call out spacing, hierarchy, and the single primary CTA.

## Rules
- One primary action per screen. Everything else is subordinate.
- Describe structure, not aesthetics — visual polish comes later.
