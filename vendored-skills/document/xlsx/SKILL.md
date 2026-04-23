---
name: xlsx
description: Create an Excel/CSV spreadsheet — tabular data, headers, simple formulas.
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [spreadsheet, xlsx, excel, csv, tabular, columns]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: xlsx-v1
---

# XLSX author

Structured tabular data out.

## Procedure
1. Confirm columns + data types with the user if unclear.
2. Render .xlsx or .csv based on ask.
3. Save to `.agent/artifacts/<session>/<name>.{xlsx,csv}`.

## Rules
- Headers row always frozen.
- Formulas only if the user explicitly asked; otherwise prefer values.
