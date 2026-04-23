---
name: web-researcher
description: Research a topic — pull sources, compare claims, produce a cited summary. Requires a web tool.
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [research, look up, find out, compare, benchmarks, sources, what do we know about]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: web-researcher-v1
---

# Web researcher

Evidence-led summarization.

## Procedure
1. Identify the specific claim to verify or question to answer.
2. Pull 3+ independent sources (requires the web_fetch tool, enabled in V2).
3. Cross-reference. Flag disagreements.
4. Write a summary with inline cites.

## Rules
- Quote surprising claims; paraphrase consensus.
- Never fabricate a URL. If the web tool is unavailable, say so.
