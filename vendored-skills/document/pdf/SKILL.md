---
name: pdf
description: Render a PDF document from structured input. For reports, handouts, summaries.
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [pdf, .pdf, handout, printable, report pdf]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: pdf-v1
---

# PDF author

Render a PDF artifact.

## Procedure
1. Compose content as markdown.
2. Render via the bundled compose script.
3. Write into `.agent/artifacts/<session>/<name>.pdf`.

## Rules
- A4 portrait default unless the user asks otherwise.
- Tables: flatten if they'd break across pages; summarize instead.
