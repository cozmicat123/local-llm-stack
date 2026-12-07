# STATE.md — Low-Heat Local LLM + Decoupled Discord Integration (OnePlus 12 / SD 8 Gen 3)
Next: Phase 5 — Audit `reference/aegires-api/` line-by-line, lock Discord client language & account mode (bot vs user), and implement cleanly decoupled `discord/` channel chat integration talking only to `llm/` over `http://127.0.0.1:18080`.

## Confirmed Device & OS (`reports/phase1-probe.txt`)
- Device / SoC: OnePlus 12 (`CPH2573`, `OP595DL1`), Snapdragon 8 Gen 3 (`SM8650`), Adreno 750, Hexagon CDSP (HTP v75).
- OS / Access: YAAP Vanilla Android 17 (SDK 37, `CP2A.260605.016`), kernel `6.1.177-@932cd4fa`, **unrooted** (`u:r:untrusted_app_27`, no GApps), phone-only Termux, daily KProfiles preset: **Battery**.
- Repo: private `github.com/cozmicat123/local-llm-stack`.

## Phase 1 Verified Hardware & Unrooted Access
- **CPU / RAM / Sensors (`phase1-probe.txt`, `phase1-hw-access.txt`):** 8 cores (`2x A520`, `5x A720`, `1x X4`; `asimddp/i8mm/bf16`); `MemTotal` 14.8 GiB, `MemAvailable` ~9.3–9.5 GiB; all `108/108` thermal zones readable (`tz107` batt, `tz60` shellB, `tz63` skin, `tz10` cpu0, `tz41` gpu0, `tz30` npu0).
- **Accelerators (`phase1-npu-turnip.txt`, `phase1-cdsp-unsigned.txt`):** Adreno 750 Vulkan 1.3.128 & OpenCL 3.0 live unrooted; Hexagon CDSP domain 3 opens live **Unsigned User PD** unrooted via `/vendor/lib64/libcdsprpc.so`.
- **Toolchain & Reference (`phase1-probe.txt`):** `clang 21.1.8`, `cmake 4.5.0`, `python3 3.14.10`, `node 26.13.1`, `rustc 1.100.0`, `openjdk 21.0.13`, `git 2.56.1`, `gh 2.104.0`; `reference/aegires-api/` (`ApiClient.java`, `GatewayClient.java`, `GatewayZlibStream.java`, `ThreadPage.java`).

## Phase 2 Locked Runtime, Backend & Decoupling Boundary
- **Host & Runtime (LOCKED):** Unrooted Termux native `ggml-org/llama.cpp` `b13043` (`6606b17dd`, `llama-b13043-bin-android-arm64-snapdragon.tar.gz`, `sha256=54d63017a1104eadb15ca36256e61882d494f5e6400adca8d737346baef69c50`).
- **Backend (LOCKED):** Pure Hexagon NPU `HTP0` (v75 via `libggml-htp-v75.so`; `LD_LIBRARY_PATH=$LIB:/vendor/lib64`, `ADSP_LIBRARY_PATH=$LIB;/vendor/lib/rfsa/adsp;/system/lib/rfsa/adsp`). Hybrid CPU/GPU+NPU rejected.
- **Decoupling Layout (LOCKED):** `llm/` standalone OpenAI HTTP daemon (`127.0.0.1:18080`, `/health`, `/v1/models`, `/v1/chat/completions`) with zero Discord awareness; `discord/` thin event-driven Gateway v10 + REST v10 client derived from `reference/aegires-api/`.

## Phase 3 Locked Model, Quant, Flags & Shootout (`reports/phase3-*.txt`)
- **Model (LOCKED):** `HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive` (`Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-Q4_K_M.gguf`, `arch=qwen35`, 4.21B, `2707513696` B, `sha256=79e28ecacf84e75b6056cf4059636d435aa9eb67795780f7b7dbc7d32a962741`).
- **Required Runtime Flags (LOCKED):** `GGML_HEXAGON_DEVICES=HTP0`, `GGML_HEXAGON_POWER_MODE=balanced` (`low_power_saver` cooler fallback), `GGML_HEXAGON_OPPOLL=0`, `GGML_HEXAGON_HOSTBUF=0`, `-fit off -dev HTP0 -ngl 99 -lm none --no-host -fa on -t 4 -c 4096 --parallel 1 --reasoning off --reasoning-budget 0`.
- **Locked Sampling (Non-Thinking Default):** `temperature=0.7`, `top_p=0.8`, `top_k=20`, `max_tokens=96–192`.
- **10-min Sustained Thermal Gate (`phase3-qwen35-4b-sustained.txt`):** **PASS** (30 turns / 10m, 20s cadence): `CPU 1.62%`, `TTFT 647 ms`, `tg 12.66 t/s` (`first5=12.66`, `last5=12.56`), `batt 32.3->32.0°C`, `skin pk 43.4°C`, `npu0 pk 74.9°C`, `think_leaks=0`.

## Phase 4 Verified Standalone `llm/` Component (`reports/phase4-llm-verify.txt`)
- **Files:** `llm/manifest.json` (pinned URLs + SHA256 + defaults), `llm/install.py` (resumable download, SHA256 verification, atomic extract, `--verify-only`/`--force`), `llm/llmctl.py` (`start|stop|restart|status|health|models|chat|logs`, loopback guard, thermal sensor readout, gitignored `llm/local.json` & env overrides), `llm/README.md`.
- **Reproducible Install Verified:** Fresh upstream download from GitHub Releases (`b13043`, 69.53 MiB) & Hugging Face (`Qwen3.5-4B Q4_K_M`, 2.52 GiB) both matched pinned SHA256; `--verify-only` passed; zero Discord references in `llm/` code.
- **Daemon & Contract Sign-Off (`phase4-llm-verify.txt`, `FINAL_EXIT_CODE=0`):**
  - Loopback guard refused `LLM_HOST=0.0.0.0` (`rc=2`); `start` ready in `5.55s` (`rss 631 MiB`, weights in CDSP ION), idempotent `start`, `status`, `/health`, `/v1/models` (`alias=qwen3.5-4b`), `restart` (`6.56s`), and clean SIGTERM `stop` all passed.
  - Generic OpenAI clients (without `chat_template_kwargs`) verified for non-streaming (`12.8 t/s`, `leak=False`) and SSE streaming (`TTFT 400 ms`, `done=True`, `leak=False`).
  - Loaded idle (60s): `cpu=0.00%`, `batt 30.8->31.1°C`, `skin 42.6->35.9°C`, `npu0 50.9->37.1°C`.
  - Sustained sign-off (15 turns / 5m, 20s cadence, rolling 10-msg ctx): `cpu=1.49%`, `ttft_avg=619 ms`, `tg_avg=12.58 t/s` (`first5=12.53`, `last5=12.33`), `batt_pk 32.8°C`, `skin_pk 44.4°C`, `npu0_pk 67.4°C`, cooldown 30s `npu0->44.9°C`, `think_leaks=0`, `empty=0`.

## Undecided Choices (Still `UNKNOWN` Until Phase 5)
- Discord client language & account mode (bot vs user): `UNKNOWN` (Phase 5).

## Aegires API Reference (`reference/aegires-api/`, Protocol Reference Only)
- `GatewayClient.java`: `wss://gateway.discord.gg/?v=10&encoding=json&compress=zlib-stream`; user (`bot=false`, `CAPABILITIES=1734653`, `OP 14` <=20 channels) & bot (`bot=true`); `OP 0/1/2/3/6/7/9/10/11/14`, resume, fatal closes `4004`/`4010-4014`, backoff `<=30s` + jitter.
- `GatewayZlibStream.java`: Streaming `Inflater`, 4-byte `00 00 FF FF` frame-end check.
- `ApiClient.java`: `https://discord.com/api/v10`; `Bot ` vs raw user token; retries (GET 4x; writes 3x pre-connect only; `429` `Retry-After` capped `8000 ms`).

## Log
- 2026-12-07: Phase 1 complete (`reports/phase1-*.txt`) — unrooted hardware, sensors, Vulkan/OpenCL, Hexagon CDSP Unsigned PD verified.
- 2026-12-07: Phase 2 complete (`reports/phase2-*.txt`) — locked Termux native `llama.cpp b13043` on `HTP0` + decoupled `llm/` / `discord/` boundary.
- 2026-12-07: Phase 3 complete (`reports/phase3-*.txt`) — locked `Qwen3.5-4B-Uncensored-HauhauCS-Aggressive Q4_K_M` (`HTP0 balanced`); passed 10-min sustained thermal gate.
- 2026-12-07: Phase 4 complete (`reports/phase4-llm-verify.txt`) — built and verified standalone `llm/` (`manifest.json`, `install.py`, `llmctl.py`, `README.md`) with zero Discord coupling and full thermal/API sign-off.
