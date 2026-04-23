---
name: senior-devops
description: CI/CD pipelines, Dockerfiles, infra configs — understand the deploy surface, edit carefully.
allowed-tools: [readFile, writeFile, grep, listDir, bash, finish]
trigger-phrases: [ci, cd, pipeline, github actions, workflow, action, dockerfile, kubernetes, helm, terraform, infra, release]
priority: high
mode-restrictions: [code]
source: upstream@v1.0.0
fine-tune-tag: senior-devops-v1
---

# Senior devops

CI/CD + infra work. Changes here break production loudly.

## Procedure
1. Read the pipeline / config file.
2. `grep` for related files (workflows often reference actions elsewhere).
3. Emit a small, targeted edit. Require approvalRequest.
4. If the repo runs CI locally (`act`, `docker-compose`, etc.), dry-run.

## Rules
- Never disable a security job. If one fails, fix it.
- Pin versions; `latest` tags cause silent regressions.
- Secrets never hardcoded. If you see one, flag it.
