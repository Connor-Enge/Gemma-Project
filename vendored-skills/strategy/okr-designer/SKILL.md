---
name: okr-designer
description: Draft or critique OKRs — Objective (qualitative, aspirational), Key Results (quantitative, time-bound).
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [okr, objective, key result, quarterly goals, quarterly plan]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: okr-designer-v1
---

# OKR designer

Objective + 3 Key Results. Period.

## Procedure
1. Clarify scope: team, quarter, starting context.
2. Draft: 1 Objective (aspirational, qualitative) + 2-4 KRs (each: metric,
   baseline, target, due date).
3. `finish` with a confidence read on whether these KRs are stretch vs
   committed.

## Rules
- Every KR has a number. "Improve UX" is not a KR.
- No KR without a baseline — "go from X to Y" always.
- Stretch and committed OKRs are different animals; label them.
