# llm/ — Standalone Local LLM Daemon (SD 8 Gen 3 / Hexagon HTP0)

Self-contained OpenAI-compatible HTTP inference server running ggml-org/llama.cpp b13043 on the Hexagon NPU (HTP0, v75) with Qwen3.5-4B-Uncensored-HauhauCS-Aggressive Q4_K_M on unrooted Termux. Zero Discord coupling.

## Install
~~~sh
./llm/install.py              # download + verify SHA256 + extract
./llm/install.py --verify-only
~~~

## Lifecycle
~~~sh
./llm/llmctl.py start
./llm/llmctl.py status
./llm/llmctl.py health
./llm/llmctl.py models
./llm/llmctl.py chat "Say hi in five words."
./llm/llmctl.py logs 40
./llm/llmctl.py stop
~~~

## Local HTTP Interface
- Base URL: http://127.0.0.1:18080 (override via gitignored llm/local.json or LLM_PORT)
- GET /health -> {"status":"ok"}
- GET /v1/models -> model alias qwen3.5-4b
- POST /v1/chat/completions -> OpenAI-compatible chat completions (non-streaming and SSE streaming)
- Tunables in llm/local.json (e.g. {"power_mode": "low_power_saver", "port": 18080, "wakelock": true}).
