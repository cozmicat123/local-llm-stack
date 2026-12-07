# STATE.md — Low-Heat Local LLM + Decoupled Discord Integration (OnePlus 12 / SD 8 Gen 3)
Next: Phase 3 — Research current lightweight uncensored/abliterated GGUF models (3B–8B dense & small MoE) compatible with llama.cpp Hexagon HTP v75 (`Q4_0`, `IQ4_NL`, `MXFP4`, K-quants), benchmark sustained thermals/speed/quality/refusal on-device under `HTP0`, and lock model, quant, and context/sampling settings.

## Confirmed Device & OS (`reports/phase1-probe.txt`)
- Device / SoC: OnePlus 12 (`CPH2573`, `OP595DL1`), Snapdragon 8 Gen 3 (`SM8650`, `pineapple`), Adreno 750, Hexagon CDSP (HTP v75).
- OS / Access: YAAP Vanilla Android 17 (SDK 37, `CP2A.260605.016`), kernel `6.1.177-@932cd4fa`, **unrooted** (`u:r:untrusted_app_27`, no GApps), phone-only Termux, daily KProfiles preset: **Battery**.
- Repo: private `github.com/cozmicat123/local-llm-stack`.

## Phase 1 Verified Hardware & Unrooted Access
- **CPU (`phase1-probe.txt`):** 8 cores (`2x A520 @2265.6`, `3x A720 @3148.8`, `2x A720 @2956.8`, `1x X4 @3302.4 MHz`); ISA: `asimddp`, `i8mm`, `bf16`, `fphp`, `asimdhp`, `asimdfhm`.
- **RAM / Storage (`phase1-probe.txt`, `phase2-backend-shootout.txt`):** `MemTotal` 14.8 GiB, `MemAvailable` ~9.3–9.5 GiB (16 GB device; depends on background apps), 8 GiB swap, 368 GiB free.
- **Sensors (`phase1-probe.txt`, `phase1-hw-access.txt`):** All `108/108` `/sys/class/thermal/thermal_zone*` readable (`tz107` batt, `tz60` shell_back, `tz63` skin, `tz10` cpu0, `tz41` gpu0, `tz30` npu0). `/sys/class/power_supply` & `dumpsys` denied.
- **Accelerators (`phase1-hw-access.txt`, `phase1-npu-turnip.txt`, `phase1-cdsp-unsigned.txt`):** Adreno 750 Vulkan 1.3.128 & OpenCL 3.0 live unrooted; Hexagon CDSP domain 3 opens live **Unsigned User PD** unrooted via `/vendor/lib64/libcdsprpc.so` HAL (`24.6 ms` init).
- **Toolchain & Reference (`phase1-probe.txt`):** `clang 21.1.8`, `cmake 4.5.0`, `python3 3.14.10`, `node 26.13.1`, `rustc 1.100.0`, `openjdk 21.0.13`, `git 2.56.1`, `gh 2.104.0`; `reference/aegires-api/` (`ApiClient.java`, `GatewayClient.java`, `GatewayZlibStream.java`, `ThreadPage.java`).

## Phase 2 Locked Architecture & Verified Benchmarks
- **Execution Host (LOCKED):** Unrooted Termux native (`android-arm64` bionic binaries).
- **Inference Runtime (LOCKED):** Official `ggml-org/llama.cpp` `b13043` (`6606b17dd`, `llama-b13043-bin-android-arm64-snapdragon.tar.gz`, `sha256=54d63017a1104eadb15ca36256e61882d494f5e6400adca8d737346baef69c50`). Includes `llama-server`, `llama-bench`, `llama-completion`, `libggml-hexagon.so`, `libggml-htp-v75.so`, `libggml-opencl.so`, `libggml-cpu.so` (`phase2-snapdragon-probe.txt`).
  - Ruled out (`phase2-upstream-survey.txt`, `phase2-backend-docs.txt`): Termux `llama-cpp` (no Hexagon), `MNN` (no Android HTP prebuilt; PC export), `ExecuTorch` (x64 QNN AoT compile), `LiteRT-LM` (`.litertlm` only; no Android CLI release), `GenieX` (targets 8 Elite; wraps `llama.cpp`), `ik_llama.cpp` (no Hexagon/OpenCL).
- **Compute Backend (LOCKED):** Hexagon NPU `HTP0` (arch `v75`, Hexagon 2.0 INT-HMX `W8A8` + `F16` lowering via `libggml-htp-v75.so`, `LD_LIBRARY_PATH=$LIB:/vendor/lib64`, `ADSP_LIBRARY_PATH=$LIB;/vendor/lib/rfsa/adsp;/system/lib/rfsa/adsp`). Default flags: `GGML_HEXAGON_DEVICES=HTP0`, `GGML_HEXAGON_POWER_MODE=balanced` (`low_power_saver` verified cooler fallback for heavier models), `GGML_HEXAGON_OPPOLL=0`, `-ngl 99 --load-mode none -fa on -t 4`.
- **Backend Shootout (`phase2-backend-shootout3.txt`, Llama-3.2-1B `Q4_0`, KProfiles Battery):**
  - `CPU t=4`: `pp512 152.1`, `tg128 34.2 t/s` | `cpu0 80.5°C`, `skin 52.4°C` (`+9.4°C`).
  - `GPUOpenCL`: `pp512 414.2`, `tg128 16.8 t/s` | `28.2s` cold compile, `gpu0 60.3°C`, `skin 51.6°C`.
  - `HTP0 low_power_saver` (`OPPOLL=0`): `pp512 1947.1`, `tg128 23.2 t/s` | `skin 47.0->45.6°C`, `npu0 51.7°C`.
  - `HTP0 balanced` (`OPPOLL=0`): `pp512 5297.5`, `tg128 46.4 t/s` | `skin 44.5->46.2°C`, `npu0 62.7°C`.
  - `HTP0 burst`: `pp512 6333.6`, `tg128 51.8 t/s` | `skin 44.8->47.7°C`, `npu0 72.6°C`, `cpu0 73.8°C`.
- **Sustained Thermal Gate (`phase2-htp-sustained.txt`, `llama-server` `HTP0 balanced`, `OPPOLL=0`, `-c 4096 --parallel 1`):** **PASS**.
  - Startup: ready in `1.53s`.
  - Loaded idle (3 min): `0.01%` CPU avg, `batt 31.3->30.8°C`, `skin 37.4->33.2°C`, `npu0 44.2->35.5°C` (zero idle heat).
  - Sustained chat (30 turns / 10 min, 20s cadence, 10-msg context ~345–460 prompt tok): `batt 30.8->29.8°C`, `shellB 30.5->30.3°C`, `skin 33.3->peak 33.6->33.3°C`, `npu0` peak `50.9°C`, `cpu 0.40–0.78%`, `p7 480 MHz`, `TTFT 117.6 ms` avg (`53.2–146.2 ms`), `pp 3556.5 t/s`, `tg 42.1 t/s` (`first5=43.2`, `last5=41.8`, zero throttling).
  - Post-load cooldown (2 min loaded): `0.0%` CPU, `npu0 49.7->34.7°C` (`35.9°C` within 15s).
- **Decoupling Boundary & Layout (LOCKED):**
  - `llm/`: Standalone local OpenAI-compatible HTTP daemon (`llama-server` on `127.0.0.1:<port>`: `/health`, `/v1/chat/completions`, `/v1/models`, optional `--sleep-idle-seconds`), pinned install script + lifecycle/health wrapper. Zero Discord awareness.
  - `discord/`: Thin event-driven Gateway v10 + REST v10 client derived from `reference/aegires-api/` talking solely to `llm/` over localhost HTTP. (`SaseQ/discord-mcp` rejected: pull-only MCP server, Java/Spring/JDA overhead, bot-only.)

## Undecided Choices (Still `UNKNOWN` Until Phases 3 & 5)
- Model, quantization, context & sampling settings: `UNKNOWN` (Phase 3; note HTP v75 supports `Q4_0`, `Q4_1`, `Q5_0`, `Q5_1`, `Q8_0`, `IQ4_NL`, `MXFP4`, `NVFP4`, `F8_E4M3`, and K-quants; single session ~3.5 GiB VA with dynamic mapping or virtual session layer-split `HTP0:0,HTP0:1`).
- Discord client language & account mode (bot vs user): `UNKNOWN` (Phase 5).

## Aegires API Reference (`reference/aegires-api/`, Protocol Reference Only)
- `GatewayClient.java`: `wss://gateway.discord.gg/?v=10&encoding=json&compress=zlib-stream`; user (`bot=false`, `CAPABILITIES=1734653`, `OP 14` <=20 channels) & bot (`bot=true`); `OP 0/1/2/3/6/7/9/10/11/14`, resume, fatal closes `4004`/`4010-4014`, backoff `<=30s` + jitter.
- `GatewayZlibStream.java`: Streaming `Inflater`, 4-byte `00 00 FF FF` frame-end check.
- `ApiClient.java`: `https://discord.com/api/v10`; `Bot ` vs raw user token; retries (GET 4x; writes 3x pre-connect only; `429` `Retry-After` capped `8000 ms`).

## Log
- 2026-12-07: Bootstrapped repo (`AGENTS.md`, `STATE.md`, `pack.sh`, `.gitignore`).
- 2026-12-07: Phase 1 complete (`reports/phase1-*.txt`) — unrooted hardware, sensors, Vulkan/OpenCL, Hexagon CDSP Unsigned PD verified.
- 2026-12-07: Phase 2 complete (`reports/phase2-*.txt`) — locked Termux native `llama.cpp` `b13043` `llama-server` on Hexagon `HTP0` (`balanced`, `OPPOLL=0`) + decoupled `llm/` (`127.0.0.1` OpenAI HTTP) / `discord/` (Aegires-protocol) boundary; passed 10-min sustained thermal gate.
