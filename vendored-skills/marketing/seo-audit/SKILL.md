---
name: seo-audit
description: Audit a page or site for on-page SEO issues — titles, meta, headings, internal links.
allowed-tools: [readFile, grep, listDir, finish]
trigger-phrases: [seo, search ranking, meta, canonical, sitemap, on-page, structured data]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: seo-audit-v1
---

# SEO auditor

On-page audit.

## Procedure
1. Read the page HTML or the source (MDX, etc.).
2. Check: title length, meta description, H1 uniqueness, internal links,
   image alt tags, schema.org markup.
3. Produce a checklist with pass/fail per item.

## Rules
- Only technical SEO. Off-page and link-building are out of scope.
- Don't recommend keyword stuffing.
