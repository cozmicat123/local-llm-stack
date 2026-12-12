# llm/ — Standalone Local LLM Daemon (SD 8 Gen 3 / Hexagon HTP0)

Self-contained OpenAI-compatible HTTP inference server running `ggml-org/llama.cpp` `b13043` on the Qualcomm Hexagon NPU (`HTP0:0,HTP0:1` 2-session layer split, v75) with `Defiant-Fable-DARK-ROAST` `Qwen3.5-9B` (`i1-IQ4_NL`, `5.17 GiB`, alias `dark-roast-9b`) on unrooted Termux. Zero Discord coupling.

## Install
~~~sh
python3 llm/install.py              # download + verify SHA256 + extract
python3 llm/install.py --verify-only
~~~

## Lifecycle
~~~sh
python3 llm/llmctl.py start
python3 llm/llmctl.py status
python3 llm/llmctl.py health
python3 llm/llmctl.py models
python3 llm/llmctl.py chat "Say hi in five words."
python3 llm/llmctl.py logs 40
python3 llm/llmctl.py stop
~~~

## Local HTTP Interface
- Base URL: `http://127.0.0.1:18080` (override via gitignored `llm/local.json` or `LLM_PORT`)
- `GET /health` -> `{"status":"ok"}`
- `GET /v1/models` -> live model alias `dark-roast-9b` (`llmctl.py status` reads this directly)
- `POST /v1/chat/completions` -> OpenAI-compatible chat completions (non-streaming and SSE streaming)
- Defaults (`llm/manifest.json`): `devices="HTP0:0,HTP0:1"`, `split_mode="layer"`, `temp=0.7`, `top_p=0.85`, `top_k=20`, `min_p=0.05`, `repeat_penalty=1.0`, `presence_penalty=0.5`, `reasoning="off"`.
- Tunables in gitignored `llm/local.json` (e.g. `{"power_mode": "low_power_saver", "port": 18080, "wakelock": false}`).
