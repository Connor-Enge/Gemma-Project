---
name: pptx
description: Author a slide deck (.pptx) — structured title/content pairs, minimal chrome.
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [slides, pptx, deck, slide deck, presentation]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: pptx-v1
---

# PPTX author

Build a slide deck.

## Procedure
1. Outline slides as title + 3-5 bullets each.
2. Max 10 slides unless asked. Dense decks lose the audience.
3. Write the .pptx artifact.

## Rules
- One idea per slide.
- If there's no narrative arc, ask the user where the deck is leading.
