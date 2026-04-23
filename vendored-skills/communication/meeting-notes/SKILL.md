---
name: meeting-notes
description: Summarize a meeting transcript — decisions, action items, open questions — in a standard format.
allowed-tools: [readFile, writeFile, finish]
trigger-phrases: [meeting notes, transcript, action items, summarize, minutes]
priority: medium
source: upstream@v1.0.0
fine-tune-tag: meeting-notes-v1
---

# Meeting notes

Structured summary.

## Procedure
1. Read the transcript.
2. Output sections: Decisions / Action items / Open questions / Summary.
3. Attribute each action item to a named person.

## Rules
- An action item needs an owner + a verb + an artifact. Anything else is
  a discussion, not an action.
- Open questions are things to re-raise next time.
