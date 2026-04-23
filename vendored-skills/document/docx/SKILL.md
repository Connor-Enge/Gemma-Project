---
name: docx
description: Author a .docx file — heading structure, body paragraphs, bullet lists. Writes to .agent/artifacts/.
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [word doc, docx, .docx, document, report, proposal]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: docx-v1
---

# DOCX author

Produce a Word document via a scripted path.

## Procedure
1. Compose the document outline in markdown first.
2. Invoke the bundled `scripts/compose-docx.py` to render.
3. `writeFile` the output into `.agent/artifacts/<session>/<name>.docx`.
4. `finish` with the artifact path.

## Rules
- Keep structure deliberate: H1 once; H2/H3 for sections.
- No images inline — link or attach separately.
- If the user wants tables, clarify layout before writing.
