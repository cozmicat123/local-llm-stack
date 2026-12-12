# local-llm-stack

Low-heat, thermally sustainable local LLM inference server and cleanly decoupled Discord user-account chat bridge for an unrooted **OnePlus 12 (`CPH2573`, Snapdragon 8 Gen 3)** running **Termux** on YAAP Vanilla (no GApps).

## Architecture

The stack is split into two strictly decoupled components communicating only over loopback HTTP (`127.0.0.1:18080`):

1. **`llm/` — Standalone Local LLM Daemon** (zero Discord coupling)
   - Runtime: `ggml-org/llama.cpp` `b13043` (`llama-b13043-bin-android-arm64-snapdragon.tar.gz`), SHA256-pinned in `llm/manifest.json`.
   - Backend: Pure Qualcomm Hexagon NPU 2-session layer split (`HTP0:0,HTP0:1`, `-sm layer`, `-ngl 99`, `-lm none`, `--no-host`, `-fa on`, unsigned CDSP User PD via `/vendor/lib64/libcdsprpc.so`).
   - Model: `mradermacher/Qwen3.5-9B-The-Defiant-Fable-DARK-ROAST-Uncensored-Heretic-NEO-IMATRIX-MAX-MTP-i1-GGUF` (`i1-IQ4_NL`, `5.17 GiB`, alias `dark-roast-9b`), SHA256-pinned in `llm/manifest.json`.
   - Interface: OpenAI-compatible HTTP API (`/health`, `/v1/models`, `/v1/chat/completions`). Reusable by any local client without modifying `llm/`.

2. **`discord/` — Decoupled Discord Chat Integration** (zero-dependency Node.js `v26+`)
   - Protocol: Discord Gateway v10 (`zlib-stream`) + REST v10 user-account mode mirrored from `reference/aegires-api/` (`Curione23/Aegires` commit `e7b2ae2`).
   - Boundary: Talks strictly to `LLM_BASE_URL` (default `http://127.0.0.1:18080`).
   - Guardrails: Isolated reply-chain memory with chronological context ordering, static KV-cacheable system prompt, clean `@handle` resolution, multi-user busy-queue handoff, cooldown rollback on LLM error, `429 Retry-After` handling, 2000-char chunking, `AEG1:` E2EE ciphertext skip, silent AutoMod/deleted-target logging, and live thermal sensor gating (`tz107` battery, `tz63` skin, `tz30` NPU).

3. **`stackctl.sh` — One-Command On-Demand Controller**
   - Starts/stops both daemons in clean order (`llm` -> `discord` on start; `discord` -> `llm` on stop) and can be symlinked to `$PREFIX/bin/bot`.

## Verified Thermal & Speed Profile (OnePlus 12 / SD 8 Gen 3)

Measured on-device on unrooted YAAP Vanilla (Android 17, KProfiles Battery) with `GGML_HEXAGON_POWER_MODE=balanced` and non-thinking defaults (`temp=0.7`, `top_p=0.85`, `top_k=20`, `min_p=0.05`, `repeat_penalty=1.0`, `presence_penalty=0.5`, `--reasoning off --reasoning-budget 0`):

- **9B NPU sustained baseline (`reports/phase2-qwen35-9b-sustained-10m.txt`):** `Qwen3.5-9B` architecture on `HTP0:0,HTP0:1` passed the 10-minute chat duty cycle with `0` think-tag leaks and cool battery/skin thermals.
- **Active `dark-roast-9b` (`i1-IQ4_NL`, `5.17 GiB`) live profile:** `~9.6 s` cold start (`~673 MiB` RSS, `~4.45 GiB` system RAM available), `6.5–7.0 tok/s` decode, `batt ~33–34 C`, `skin ~33–36 C`, `npu0 ~42–50 C` during live Discord replies and `discord/verify.mjs`.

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

3. Configure the Discord integration (gitignored `discord/.env`):

    cp discord/.env.example discord/.env
    chmod 600 discord/.env

   Edit `discord/.env` to set `DISCORD_TOKEN` (raw user token, no `Bot ` prefix) and `DISCORD_CHANNELS` (comma-separated allowlisted channel IDs).

4. Optionally install the `bot` command into Termux `PATH`:

    ln -sfn "$HOME/local-llm-stack/stackctl.sh" "$PREFIX/bin/bot"

5. Start, inspect, and stop on demand:

    bot start
    bot status
    bot logs 30
    bot restart
    bot stop

## Operations & Tuning

- **Manage components individually:**

    python3 llm/llmctl.py {start|stop|restart|status|health|models|chat|logs}
    node discord/discordctl.mjs {start|stop|restart|status|logs}

- **Cooler NPU profile or custom port:** create gitignored `llm/local.json`, for example:

    {"power_mode": "low_power_saver", "port": 18080, "wakelock": false}

- **Optional local few-shot overrides:** create gitignored `discord/few_shot.json` and point `LLM_FEW_SHOT_FILE=discord/few_shot.json` in `discord/.env` (disabled by default).
- **Run unit + live local integration test suite:**

    node discord/verify.mjs

- **Component docs:** see `llm/README.md`, `discord/README.md`, and `HANDOFF.md`.

## Repository Layout

- `stackctl.sh` — Unified start/stop/restart/status/logs wrapper for `llm/` + `discord/`.
- `llm/` — Pinned manifest, SHA256 installer, and `llama-server` lifecycle controller.
- `discord/` — Zero-dependency Node.js Gateway/REST bridge, controller, and verifier.
- `reference/aegires-api/` — Reference Discord protocol files (`Curione23/Aegires`).
- `reports/` — Verified hardware probe, thermal shootout, and sign-off reports.

## Security & Hygiene

- Never commit `discord/.env`, `discord/few_shot.json`, `llm/local.json`, real Discord tokens, personal channel/user IDs, runtime archives (`llm/.runtime/`), or model weights (`llm/.models/`).
- `llm/llmctl.py` enforces loopback-only binding (`127.0.0.1`) by default (`allow_non_loopback: false`).
