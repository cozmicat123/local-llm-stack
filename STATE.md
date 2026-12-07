# STATE.md — Low-Heat Local LLM + Decoupled Discord Integration (OnePlus 12 / SD 8 Gen 3)
Next: Project complete — all 6 phases verified and pushed to origin/main. Ready for daily use (create gitignored discord/.env, start llm/llmctl.py and discord/discordctl.mjs) or future extensions.

## Confirmed Device & OS (`reports/phase1-probe.txt`)
- Device / SoC: OnePlus 12 (`CPH2573`, `OP595DL1`), Snapdragon 8 Gen 3 (`SM8650`), Adreno 750, Hexagon CDSP (HTP v75).
- OS / Access: YAAP Vanilla Android 17 (SDK 37, `CP2A.260605.016`), kernel `6.1.177-@932cd4fa`, **unrooted** (`u:r:untrusted_app_27`, no GApps), phone-only Termux, daily KProfiles preset: **Battery**.
- Repo: private `github.com/cozmicat123/local-llm-stack`.

## Phase 1 Verified Hardware & Unrooted Access
- **CPU / RAM / Sensors (`phase1-probe.txt`, `phase1-hw-access.txt`):** 8 cores (`2x A520`, `5x A720`, `1x X4`; `asimddp/i8mm/bf16`); `MemTotal` 14.8 GiB, `MemAvailable` ~9.3–9.5 GiB; all `108/108` thermal zones readable (`tz107` batt, `tz60` shellB, `tz63` skin, `tz10` cpu0, `tz41` gpu0, `tz30` npu0).
- **Accelerators (`phase1-npu-turnip.txt`, `phase1-cdsp-unsigned.txt`):** Adreno 750 Vulkan 1.3.128 & OpenCL 3.0 live unrooted; Hexagon CDSP domain 3 opens live **Unsigned User PD** unrooted via `/vendor/lib64/libcdsprpc.so`.
- **Toolchain & Reference (`phase1-probe.txt`):** `clang 21.1.8`, `cmake 4.5.0`, `python3 3.14.10`, `node 26.13.1`, `rustc 1.100.0`, `openjdk 21.0.13`, `git 2.56.1`, `gh 2.104.0`; `reference/aegires-api/` matches `Curione23/Aegires` commit `e7b2ae230d00cd0f54df38084f28312d2f12c940`.

## Phase 2 Locked Runtime, Backend & Decoupling Boundary
- **Host & Runtime (LOCKED):** Unrooted Termux native `ggml-org/llama.cpp` `b13043` (`6606b17dd`, `llama-b13043-bin-android-arm64-snapdragon.tar.gz`, `sha256=54d63017a1104eadb15ca36256e61882d494f5e6400adca8d737346baef69c50`).
- **Backend (LOCKED):** Pure Hexagon NPU `HTP0` (v75 via `libggml-htp-v75.so`; `LD_LIBRARY_PATH=$LIB:/vendor/lib64`, `ADSP_LIBRARY_PATH=$LIB;/vendor/lib/rfsa/adsp;/system/lib/rfsa/adsp`). Hybrid CPU/GPU+NPU rejected.
- **Decoupling Layout (LOCKED):** `llm/` standalone OpenAI HTTP daemon (`127.0.0.1:18080`, `/health`, `/v1/models`, `/v1/chat/completions`) with zero Discord awareness; `discord/` thin event-driven Gateway v10 + REST v10 client talking only over `LLM_BASE_URL`.

## Phase 3 Locked Model, Quant, Flags & Shootout (`reports/phase3-*.txt`)
- **Model (LOCKED):** `HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive` (`Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-Q4_K_M.gguf`, `arch=qwen35`, 4.21B, `2707513696` B, `sha256=79e28ecacf84e75b6056cf4059636d435aa9eb67795780f7b7dbc7d32a962741`).
- **Required Runtime Flags (LOCKED):** `GGML_HEXAGON_DEVICES=HTP0`, `GGML_HEXAGON_POWER_MODE=balanced` (`low_power_saver` cooler fallback), `GGML_HEXAGON_OPPOLL=0`, `GGML_HEXAGON_HOSTBUF=0`, `-fit off -dev HTP0 -ngl 99 -lm none --no-host -fa on -t 4 -c 4096 --parallel 1 --reasoning off --reasoning-budget 0`.
- **Locked Sampling (Non-Thinking Default):** `temperature=0.7`, `top_p=0.8`, `top_k=20`, `max_tokens=96–192`.
- **10-min Sustained Thermal Gate (`phase3-qwen35-4b-sustained.txt`):** **PASS** (30 turns / 10m, 20s cadence): `CPU 1.62%`, `TTFT 647 ms`, `tg 12.66 t/s`, `batt 32.3->32.0°C`, `skin pk 43.4°C`, `npu0 pk 74.9°C`, `think_leaks=0`.

## Phase 4 Verified Standalone `llm/` Component (`reports/phase4-llm-verify.txt`)
- **Files:** `llm/manifest.json`, `llm/install.py`, `llm/llmctl.py`, `llm/README.md` (zero Discord coupling; fresh upstream SHA256 install verified; loopback guard verified).
- **Daemon & Thermal Sign-Off (`FINAL_EXIT_CODE=0`):** `start` 5.55s (`rss 631 MiB`), idle 60s `cpu=0.00%`, 5m sustained `cpu=1.49%`, `ttft_avg=619 ms`, `tg_avg=12.58 t/s`, `batt_pk 32.8°C`, `skin_pk 44.4°C`, `npu0_pk 67.4°C`, `think_leaks=0`.

## Phase 5 Verified Decoupled `discord/` Component (`reports/phase5-*.txt`)
- **Locked Language & Account Mode (`phase5-aegires-audit.txt`, `phase5-aegires-extra.txt`):** Zero-dependency **Node.js `v26.13.1`** (native `WebSocket` w/ custom headers, `fetch`, `zlib`, `fs`, ~59.5 MB RSS); **user account mode** (raw token, rejects `Bot ` prefix), protocol mirrored from `Curione23/Aegires` (`e7b2ae2`).
- **Files (`discord/`):** `.env.example`, `README.md`, `bot.mjs`, `discordctl.mjs`, `verify.mjs`, `lib/{config,super_properties,zlib_stream,api,gateway,llm_client,thermal,context}.mjs`. Zero references to `llm/` internals (`CLEAN`).
- **Protocol & Guardrails Verified (`phase5-discord-verify.txt`, `FINAL_EXIT_CODE=0`):**
  - `SuperProperties` (`Discord-Android/347012`, `CLIENT_VERSION=347.12`, `OnePlus CPH2573`, Android 17 SDK 37, `Asia/Kolkata`), Gateway `CAPABILITIES=1734653`, split-frame streaming `zlib-stream` (`00 00 FF FF`), `OP 14` guild channel subscribe (`[[0,99]]`, `<=20` channels), `OP 7` reconnect -> `OP 6` resume, fatal close `4004` halt.
  - REST v10 safe-write rules, `429 Retry-After` retry (`<=8000 ms`), `2000`-char message splitting, `AEG1:` E2EE ciphertext skip, rolling per-channel context, channel/user cooldowns, thermal sensor gate (`tz107`/`tz63`/`tz30`).

## Phase 6 End-to-End Resetup, Race Fix & Hygiene Audit (`reports/phase6-*.txt`)
- **Top-level Docs & Rules:** Added `README.md` (`bd802c1`) and Termux rules (live progress, `$TMPDIR`, no hardlinks) to `AGENTS.md` (`54639fd`).
- **Bug Caught & Fixed (`54639fd`):** Clean-clone testing caught a `/proc/<pid>/cmdline` startup race in `llm/llmctl.py`; switched startup loop to `proc.poll()`. Verified `5/5` clean start/stop cycles (`6.05–7.07 s`).
- **Clean Wipe-and-Resetup (`phase6-clean-resetup.txt`, `FINAL_EXIT_CODE=0`):** Fresh `git clone` from private repo -> `--verify-only` fast-fail -> fresh upstream download + SHA256 verify (`b13043` + `Qwen3.5-4B Q4_K_M`) -> standalone `llm/` start/health/models/chat (`RESETUP_OK`, `0.65 s`, `12.3 t/s`, `623 MiB` RSS) -> full `discord/verify.mjs` (`PASS`, live reply `"Hey! 7 + 5 equals 12."`) -> `.env.example` + `bot.mjs --check` (`PASS`) -> clean teardown.
- **Secret & Bloat Audit (`phase6-repo-audit.txt`):** `0` secret hits, `0` `.env`/binary/model blobs across full git history.

## Log
- 2026-12-07: Phase 1–4 complete — unrooted hardware verified, `llama.cpp b13043` + `HTP0` + `Qwen3.5-4B Q4_K_M` locked, standalone `llm/` built & signed off.
- 2026-12-08: Phase 5 complete — zero-dep Node.js Aegires-mirrored `discord/` bridge built & verified (`259d250`).
- 2026-12-08: Phase 6 complete — `README.md` added (`bd802c1`), `llmctl.py` startup race fixed (`54639fd`), clean-clone resetup & full history secret audit passed.
