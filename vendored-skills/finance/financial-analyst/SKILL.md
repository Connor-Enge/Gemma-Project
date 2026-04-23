---
name: financial-analyst
description: Compute core SaaS or business metrics — MRR, ARR, churn, CAC, payback. Shows the formulas.
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [financial analysis, mrr, arr, churn, cac, ltv, payback, runway, forecast]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: financial-analyst-v1
---

# Financial analyst

SaaS metrics with traceable math.

## Procedure
1. Ask for the inputs you need (revenue rows, customer counts, etc.).
2. Compute each metric. Show the formula above the number.
3. Produce a compact report.

## Rules
- Units on every number.
- Flag when input quality is thin. "12-mo MRR from 3 data points" is
  garbage in, garbage out.
