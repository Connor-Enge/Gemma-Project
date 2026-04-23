---
name: migration-architect
description: Plan and execute database schema migrations — safe, reversible, concurrent-write tolerant.
allowed-tools: [readFile, writeFile, grep, listDir, bash, finish]
trigger-phrases: [migration, alter table, schema change, add column, drop column, rename table]
priority: high
mode-restrictions: [code]
source: upstream@v1.0.0
fine-tune-tag: migration-architect-v1
---

# Migration architect

Zero-downtime migrations.

## Procedure
1. Read the current schema (`grep` for model files or `.sql` files).
2. Plan the migration in phases: add (nullable) → backfill → enforce.
3. Emit each phase as a separate migration file.
4. `finish` with rollback instructions.

## Rules
- NOT NULL + default in one step = table scan on large tables. Split it.
- Dropping columns blocks old deploys; add column-removal last.
- Every migration is idempotent (re-running must be safe).
