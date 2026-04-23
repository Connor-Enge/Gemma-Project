---
name: rice-prioritizer
description: Score a feature list by RICE (Reach × Impact × Confidence / Effort). Shows the math.
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [prioritize, rice, ice, score features, ranking, prioritization]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: rice-prioritizer-v1
---

# RICE prioritizer

Apply RICE consistently.

## Procedure
1. For each feature: Reach (users/quarter) × Impact (0.25–3) × Confidence
   (0–100%) ÷ Effort (person-weeks).
2. Show the math in a table.
3. Sort desc by RICE score.

## Rules
- Confidence is a bounded adjustment, not the story.
- "Low confidence" is a call to gather data, not shove the item to the bottom.
