# local-llm-stack

Low-heat, thermally sustainable local LLM inference server and cleanly decoupled Discord user-account chat bridge for an unrooted **OnePlus 12 (`CPH2573`, Snapdragon 8 Gen 3)** running **Termux** on YAAP Vanilla (no GApps).

## Architecture

The stack is split into two strictly decoupled components communicating only over loopback HTTP (`127.0.0.1:18080`):

1. **`llm/` — Standalone Local LLM Daemon** (zero Discord coupling)
   - Runtime: `ggml-org/llama.cpp` `b13043` (`llama-b13043-bin-android-arm64-snapdragon.tar.gz`), SHA256-pinned in `llm/manifest.json`.
   - Backend: Pure Qualcomm Hexagon NPU `HTP0` (v75 via `libggml-htp-v75.so`, unsigned CDSP User PD via `/vendor/lib64/libcdsprpc.so`).
   - Model: `HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive` (`Q4_K_M`, 4.21B, 2.71 GB), SHA256-pinned in `llm/manifest.json`.
   - Interface: OpenAI-compatible HTTP API (`/health`, `/v1/models`, `/v1/chat/completions`, model alias `qwen3.5-4b`). Reusable by any local client without modifying `llm/`.

2. **`discord/` — Decoupled Discord Chat Integration** (zero-dependency Node.js `v26+`)
   - Protocol: Discord Gateway v10 (`zlib-stream`) + REST v10 user-account mode mirrored from `reference/aegires-api/` (`Curione23/Aegires` commit `e7b2ae2`).
   - Boundary: Talks strictly to `LLM_BASE_URL` (default `http://127.0.0.1:18080`).
   - Guardrails: Rolling per-channel memory, channel/user cooldowns, `429 Retry-After` handling, 2000-char chunking, `AEG1:` E2EE ciphertext skip, and live thermal sensor gating (`tz107` battery, `tz63` skin, `tz30` NPU).

## Verified Thermal & Speed Profile (OnePlus 12 / SD 8 Gen 3)

Measured on-device on unrooted YAAP Vanilla (Android 17, KProfiles Battery) with `GGML_HEXAGON_POWER_MODE=balanced` and non-thinking defaults (`temp=0.7`, `top_p=0.8`, `top_k=20`, `--reasoning off --reasoning-budget 0`):

- **Cold start / RAM (`reports/phase4-llm-verify.txt`):** `5.55 s` to `/health`, `~631 MiB` RSS.
- **Idle loaded (60 s):** `0.00%` CPU.
- **10-min sustained chat duty cycle (`reports/phase3-qwen35-4b-sustained.txt`, 30 turns, 20 s cadence):**
  - CPU: `1.62%` avg
  - Latency / Speed: `647 ms` avg TTFT, `12.66 tok/s` decode
  - Thermals: Battery `32.3 -> 32.0 C`, skin peak `43.4 C`, NPU peak `74.9 C`, `0` think-tag leaks.

## Prerequisites (Termux)

Install required Termux packages (verified with `python3 3.14`, `node v26.13`, `git 2.56`, `curl 8.23`, `tar 1.35`):

    pkg update
    pkg install -y git python nodejs curl tar coreutils

## Clean Setup from Scratch

1. Clone this repository:

    git clone https://github.com/cozmicat123/local-llm-stack.git ~/local-llm-stack
    cd ~/local-llm-stack

2. Download, SHA256-verify, and extract the pinned `llama.cpp` runtime and GGUF model:

    python3 llm/install.py
    python3 llm/install.py --verify-only

3. Start and verify the standalone local LLM server:

    python3 llm/llmctl.py start
    python3 llm/llmctl.py status
    python3 llm/llmctl.py health
    python3 llm/llmctl.py models
    python3 llm/llmctl.py chat "Say hi in five words."

4. Configure the Discord integration (gitignored `discord/.env`):

    cp discord/.env.example discord/.env
    chmod 600 discord/.env

   Edit `discord/.env` to set `DISCORD_TOKEN` (raw user token, no `Bot ` prefix) and `DISCORD_CHANNELS` (comma-separated allowlisted channel IDs).

5. Run pre-flight checks and start the Discord bridge:

    node discord/bot.mjs --check
    node discord/discordctl.mjs start
    node discord/discordctl.mjs status
    node discord/discordctl.mjs logs 40

## Operations & Tuning

- **Stop both services:**

    node discord/discordctl.mjs stop
    python3 llm/llmctl.py stop

- **Cooler NPU profile or custom port:** create gitignored `llm/local.json`, for example:

    {"power_mode": "low_power_saver", "port": 18080, "wakelock": false}

- **Run offline + live local integration test suite:**

    node discord/verify.mjs

- **Component docs:** see `llm/README.md` and `discord/README.md`.

## Repository Layout

- `llm/` — Pinned manifest, SHA256 installer, and `llama-server` lifecycle controller.
- `discord/` — Zero-dependency Node.js Gateway/REST bridge, controller, and verifier.
- `reference/aegires-api/` — Reference Discord protocol files (`Curione23/Aegires`).
- `reports/` — Verified hardware probe, thermal shootout, and sign-off reports.

## Security & Hygiene

- Never commit `discord/.env`, `llm/local.json`, real Discord tokens, personal channel/user IDs, runtime archives (`llm/.runtime/`), or model weights (`llm/.models/`).
- `llm/llmctl.py` enforces loopback-only binding (`127.0.0.1`) by default (`allow_non_loopback: false`).
