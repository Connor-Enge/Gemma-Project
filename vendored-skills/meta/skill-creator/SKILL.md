---
name: skill-creator
description: Author a new SKILL.md — draft frontmatter, procedure, rules. Self-hosting.
allowed-tools: [readFile, writeFile, listDir, finish]
trigger-phrases: [create skill, new skill, author skill, skill.md, write a skill]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: skill-creator-v1
---

# Skill creator

Create a new skill.

## Procedure
1. Ask: name, description, one-line trigger, allowed-tools.
2. Draft SKILL.md with: Procedure (numbered) + Rules (bulleted).
3. Run the security auditor before finishing.

## Rules
- Procedure is numbered; rules are bulleted. Consistent across all
  shipped skills.
- Every skill ends by calling `finish`.
