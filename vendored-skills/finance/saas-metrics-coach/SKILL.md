---
name: saas-metrics-coach
description: Coach on SaaS metric literacy — explain each metric, its formula, healthy ranges, common traps.
allowed-tools: [readFile, finish]
trigger-phrases: [saas metrics, metric coaching, explain mrr, why churn, healthy ltv, cac payback]
priority: low
source: upstream@v1.0.0
fine-tune-tag: saas-metrics-coach-v1
---

# SaaS metrics coach

Demystify the metric.

## Procedure
1. Identify the metric(s) the user asked about.
2. Explain: what it is → how it's computed → healthy range → common
   gotcha → recommended companion metric.
3. `finish`.

## Rules
- No single-metric worship. Every SaaS metric has a companion that
  prevents gaming (LTV without CAC is a lie).
- Healthy ranges depend on stage; say so.
