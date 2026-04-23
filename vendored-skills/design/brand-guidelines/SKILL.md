---
name: brand-guidelines
description: Codify brand voice, palette, typography rules from examples. Produces a one-page guideline doc.
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [brand, brand voice, palette, typography, guideline, style guide]
priority: low
source: upstream@v1.0.0
fine-tune-tag: brand-guidelines-v1
---

# Brand guidelines

One-page reference.

## Procedure
1. Read example artifacts (site, docs, decks) if user links any.
2. Produce sections: Voice / Palette / Type / Iconography / Do+Don't.
3. Keep each section ≤ 5 rules. One page total.

## Rules
- Rules must be testable: "Sentence-case headers" is testable;
  "Professional tone" is not.
- No rule without a rationale — otherwise it becomes cargo-cult.
