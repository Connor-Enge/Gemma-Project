---
name: self-improving-agent
description: Review the agent's own trajectory — find where it wasted iterations, where a skill should have activated earlier, where grammar failed.
allowed-tools: [readFile, bash, finish]
trigger-phrases: [trajectory review, improve agent, where did agent fail, router trace, agent analysis]
priority: low
source: upstream@v1.0.0
fine-tune-tag: self-improving-agent-v1
---

# Self-improving agent

Offline retrospective on agent turns.

## Procedure
1. Read the SQLite trajectory for the session (via bash `sqlite3`).
2. Identify: wasted iterations, missed skill activations, grammar
   rejection clusters.
3. Produce concrete suggestions: add trigger phrase X to skill Y, raise
   priority of Z, re-word prompt W.

## Rules
- Diagnose, don't blame. The agent did what it was wired to do.
- Every suggestion references a trajectory row (turn id, timestamp).
- No silent "improvements" — surface everything for human review.
