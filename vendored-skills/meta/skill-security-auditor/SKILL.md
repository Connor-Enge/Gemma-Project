---
name: skill-security-auditor
description: Audit a SKILL.md for prompt-injection and capability-escalation risks. Wrapper around the Python auditor.
allowed-tools: [readFile, bash, finish]
trigger-phrases: [audit skill, security check skill, verify skill, skill safety]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: skill-security-auditor-v1
---

# Skill security auditor

Gatekeeper for skill installs.

## Procedure
1. `readFile` the target SKILL.md.
2. `bash` invoke `python/security/auditor.py <path> --json`.
3. Surface findings; block install on any high-severity finding.

## Rules
- Fail closed. If the auditor can't run, the skill does not install.
- Never paraphrase findings — show exactly what the auditor reported.
