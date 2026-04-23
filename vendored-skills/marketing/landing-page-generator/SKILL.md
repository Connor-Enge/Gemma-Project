---
name: landing-page-generator
description: Generate a landing page outline — hero, social proof, benefits, CTA. Writes markdown.
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [landing page, lp, marketing page, launch page, product page]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: landing-page-generator-v1
---

# Landing-page generator

Conversion-oriented structure.

## Procedure
1. Clarify audience + CTA.
2. Produce: Hero (headline + subhead + CTA) → Social proof → 3 benefits
   → Pricing or CTA → Footer.
3. Write to an .md file.

## Rules
- One CTA, repeated. Multiple CTAs dilute conversion.
- Every benefit is a specific win the user gets.
