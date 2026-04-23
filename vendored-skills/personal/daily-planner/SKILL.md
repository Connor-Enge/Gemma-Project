---
name: daily-planner
description: Plan a focused day — priorities, time blocks, end-of-day review prompts.
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [plan my day, daily plan, today, schedule, priorities]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: daily-planner-v1
---

# Daily planner

Produce a realistic day plan.

## Procedure
1. Ask for the user's 3 priorities (or infer from open context).
2. Propose time blocks in 25-90 min chunks with buffers.
3. End with a 1-line review prompt for end-of-day.

## Rules
- Max 3 priorities. Four priorities = none.
- Never schedule more than 5 hours of deep work — the rest is overhead.
