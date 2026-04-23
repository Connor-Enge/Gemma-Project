---
name: code-to-prd
description: Reverse-engineer a PRD from existing code — useful for audits, documentation catch-up, handoff.
allowed-tools: [readFile, grep, listDir, writeFile, finish]
trigger-phrases: [reverse engineer, prd from code, document what we have, audit code, prd backfill]
priority: medium
mode-restrictions: [code]
source: upstream@v1.0.0
fine-tune-tag: code-to-prd-v1
---

# Code → PRD

Reconstruct the spec from the implementation.

## Procedure
1. Walk the feature's entry points (`grep` + `readFile`).
2. Extract: user-visible behavior, inputs, outputs, error cases.
3. Write a PRD-style doc: Problem / User / Behavior / Edge cases.

## Rules
- Behavior per the code, not what it "should" do. Flag discrepancies as
  open questions.
- Don't rewrite, just document.
