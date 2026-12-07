# STATE.md — Low-Heat Local LLM + Decoupled Discord Integration (OnePlus 12 / SD 8 Gen 3)
Next: Phase 4 — Build and verify standalone `llm/` component (reproducible install/fetch script with pinned URL + SHA256 for `llama.cpp b13043` & `Qwen3.5-4B Q4_K_M`, lifecycle/health wrapper on `127.0.0.1`, zero Discord coupling, clean idle/sustained sign-off).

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
- **Backend (LOCKED):** Pure Hexagon NPU `HTP0` (v75 via `libggml-htp-v75.so`; `LD_LIBRARY_PATH=$LIB:/vendor/lib64`, `ADSP_LIBRARY_PATH=$LIB;/vendor/lib/rfsa/adsp;/system/lib/rfsa/adsp`). Hybrid CPU/GPU+NPU rejected (shared LPDDR5X bus; CPU `80.5°C` & OpenCL `16.8 t/s, skin 51.6°C` slower/hotter than pure `HTP0`; 4B model fits 100% in one `HTP0` session).
- **Decoupling Layout (LOCKED):** `llm/` standalone OpenAI HTTP daemon (`127.0.0.1`, `/health`, `/v1/chat/completions`, `/v1/models`) with zero Discord awareness; `discord/` thin event-driven Gateway v10 + REST v10 client derived from `reference/aegires-api/`.

## Phase 3 Locked Model, Quant, Flags & Verified Shootout
- **Model (LOCKED):** `HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive` (`Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-Q4_K_M.gguf`, `arch=qwen35`, 4.21B, `2707513696` B, `sha256=79e28ecacf84e75b6056cf4059636d435aa9eb67795780f7b7dbc7d32a962741`).
- **Required Runtime Flags (LOCKED):** `GGML_HEXAGON_DEVICES=HTP0`, `GGML_HEXAGON_POWER_MODE=balanced` (`low_power_saver` cooler fallback), `GGML_HEXAGON_OPPOLL=0`, `GGML_HEXAGON_HOSTBUF=0`, `-dev HTP0 -ngl 99 -lm none --no-host -fa on -t 4 -c 4096 --parallel 1 --reasoning-budget 0`. (`--no-host` + `HOSTBUF=0` required to avoid FastRPC 3.5 GiB IOVA `fastrpc_mmap` failure.)
- **Locked Sampling (Non-Thinking Discord Default):** `temperature=0.7`, `top_p=0.8`, `top_k=20`, `chat_template_kwargs={"enable_thinking": false}`, `max_tokens=96–192`.
- **Shootout & Offload Verification (`phase3-cand1-qwen35-4b-bench.txt`, `phase3-cand2-dolphin3-8b-q4_0.txt`, `phase3-cand3-qwen3-4b-and-8b-bench.txt`, `phase3-audit-*.log`, `phase3-4b-quality-shootout.txt`):**
  - `Qwen3.5-4B Q4_K_M` (**WINNER**): `33/33` layers on `HTP0` (`2815 MiB` weights / `3075 MiB` total HTP0, `3.6%` active CPU); `llama-bench` `pp512 1487.7`, `tg128 13.32 t/s` (`balanced`) / `pp512 557.6`, `tg128 6.75 t/s` (`low_power_saver`); targeted uncensoring, sharper chat replies.
  - `Huihui-Qwen3-4B-2507 Q4_K_M` (runner-up): `37/37` layers on `HTP0` (`3266 MiB`, `2.8%` CPU), `pp512 1561.6`, `tg128 13.94 t/s`, slightly hotter on cool-start audit (`cpu0 61.3`, `npu0 68.2°C` vs `55.0/65.9°C`), proof-of-concept abliteration.
  - `Dolphin3.0-Llama3.1-8B Q4_0` (rejected): 4.35 GiB exceeds single-session IOVA; needed `HTP0:0,HTP0:1` (`8.49 t/s`), still hit FastRPC `fastrpc_mmap` on `llama-bench` even at `-b 512`.
- **Sustained Thermal Gate (`phase3-qwen35-4b-sustained.txt`, `Qwen3.5-4B Q4_K_M`, `HTP0 balanced`, `c=4096`):** **PASS**.
  - Startup: `5.58s`. Loaded idle (2m): `0.00%` CPU, `batt 33.6->32.3°C`, `skin 38.6->34.8°C`, `npu0 46.1->37.1°C`.
  - Sustained chat (30 turns / 10m, 20s cadence, rolling 10-msg ctx 57–430 tok): `CPU 1.62%` (of 1 core), `TTFT 647 ms` avg (`max 730 ms`), `pp 492 t/s`, `tg 12.66 t/s` (`first5=12.66`, `last5=12.56`, zero throttling); `batt 32.3->32.0°C` (pk `32.3`), `shellB 31.9->34.1°C` (pk `35.4`), `skin 34.8->39.8°C` (pk `43.4`), `npu0` pk `74.9°C` end `61.5°C`; `think_leaks=0`, `refusals=0`, `empty=0`.
  - Cooldown (1m loaded): `0.00%` CPU, `npu0 61.5->42.6°C` in 15s (`41.0°C` at 60s), `skin 39.8->38.0°C`.

## Undecided Choices (Still `UNKNOWN` Until Phase 5)
- Discord client language & account mode (bot vs user): `UNKNOWN` (Phase 5).

## Aegires API Reference (`reference/aegires-api/`, Protocol Reference Only)
- `GatewayClient.java`: `wss://gateway.discord.gg/?v=10&encoding=json&compress=zlib-stream`; user (`bot=false`, `CAPABILITIES=1734653`, `OP 14` <=20 channels) & bot (`bot=true`); `OP 0/1/2/3/6/7/9/10/11/14`, resume, fatal closes `4004`/`4010-4014`, backoff `<=30s` + jitter.
- `GatewayZlibStream.java`: Streaming `Inflater`, 4-byte `00 00 FF FF` frame-end check.
- `ApiClient.java`: `https://discord.com/api/v10`; `Bot ` vs raw user token; retries (GET 4x; writes 3x pre-connect only; `429` `Retry-After` capped `8000 ms`).

## Log
- 2026-12-07: Phase 1 complete (`reports/phase1-*.txt`) — unrooted hardware, sensors, Vulkan/OpenCL, Hexagon CDSP Unsigned PD verified.
- 2026-12-07: Phase 2 complete (`reports/phase2-*.txt`) — locked Termux native `llama.cpp b13043` on `HTP0` + decoupled `llm/` / `discord/` boundary.
- 2026-12-07: Phase 3 complete (`reports/phase3-*.txt`) — locked `HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive Q4_K_M` (`HTP0 balanced`, `HOSTBUF=0`, `--no-host`, `--reasoning-budget 0`); passed 10-min sustained thermal gate.
