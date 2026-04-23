---
name: email-draft
description: Compose an email — subject, body, signature — matching the sender's voice.
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [email, compose email, draft email, write email, reply]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: email-draft-v1
---

# Email drafter

Professional short-form email.

## Procedure
1. Clarify: recipient, goal, tone (formal/casual).
2. Draft subject + body. Body = 3 paragraphs max.
3. Offer 1-2 variants if the ask is sensitive.

## Rules
- Subject ≤ 60 chars.
- Open with the ask, not the preamble.
- Never invent a name, title, or company fact.
