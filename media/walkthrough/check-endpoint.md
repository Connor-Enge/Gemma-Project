# Verify your endpoint

Gemma Agent connects to a locally running inference server — it does not
call out to any cloud service.

## Recommended setups

- **Ollama** — `ollama serve` on the default port (`http://localhost:11434`).
  Use `gemmaChatExp.apiStyle = "ollama"`.
- **llama.cpp server** — `./server -m model.gguf` with the OpenAI-compatible
  endpoint. Use `gemmaChatExp.apiStyle = "openai"`.
- **LM Studio / vLLM / OpenAI-compatible gateway** — same as llama.cpp.

The **Check Endpoint** action pings the server's model list and reports
back. If it fails, you can edit the endpoint inline.
