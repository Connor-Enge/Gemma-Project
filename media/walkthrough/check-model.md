# Pick a model

Gemma Agent is built around small local models (2B–12B parameters).
Recommended starting points:

- **Ollama**: `ollama pull gemma3:4b` or `ollama pull gemma3:12b` for
  capable agent-style reasoning on a single GPU.
- **llama.cpp**: any Gemma-family GGUF works — 4-bit quantisation fits
  most dev workstations.

The **Pick Model** action queries your server's model list and offers it as
a quick-pick. Your choice is saved to `gemmaChatExp.model`.

### Grammar-constrained mode

If you plan to use agent mode with GBNF grammar enforcement, prefer
**llama.cpp** over Ollama — Ollama doesn't currently expose grammar
parameters on the OpenAI-compatible endpoint.
