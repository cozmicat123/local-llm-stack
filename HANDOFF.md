# HANDOFF.md — local-llm-stack

## Quick Start / Stop (On-Demand)
`stackctl.sh` is symlinked to `$PREFIX/bin/bot` (with `bot-start`, `bot-stop`, `bot-restart`, `bot-status`, and `bot-logs` shell aliases in `~/.bashrc`):

~~~sh
bot start          # starts llm (HTP0:0,HTP0:1) then discord bridge (idempotent)
bot stop           # stops discord bridge then llm daemon cleanly
bot restart        # clean stop + start of both
bot status         # live status, PIDs, model alias, and thermal readings
bot logs 30        # tail both llm and discord logs (or: bot logs llm 40 / bot logs discord 40)
~~~

## Active Configuration
- **Model:** `Qwen3.5-9B-The-Defiant-Fable-DARK-ROAST-Uncensored-Heretic-NEO-IMATRIX-MAX-MTP.i1-IQ4_NL.gguf` (`5.17 GiB`, alias `dark-roast-9b`, SHA256-pinned in `llm/manifest.json`).
- **Runtime:** `llama.cpp` `b13043` on unrooted Hexagon CDSP NPU (`HTP0:0,HTP0:1`, `-sm layer`, `--no-host`, `-fa on`, `GGML_HEXAGON_POWER_MODE=balanced`).
- **Local secrets / prompt tuning:** Stored strictly in gitignored `discord/.env` (never committed). Edit `LLM_SYSTEM_PROMPT` there anytime and run `node discord/discordctl.mjs restart` (or `bot restart`).
- **Optional daemon overrides:** Create gitignored `llm/local.json` (e.g., `{"power_mode": "low_power_saver"}`) and run `python3 llm/llmctl.py restart`.

## Verification & Recovery
- **Verify end-to-end stack:** `node discord/verify.mjs` (runs unit tests + live local LLM + mock Discord Gateway/REST checks).
- **If Android LMK evicts `llama-server` under heavy multitasking:** Run `bot start` (idempotently brings `llama-server` back up and keeps or starts the Discord bridge).
- **Reinstall runtime/model from scratch:** `python3 llm/install.py && python3 llm/install.py --verify-only`.
