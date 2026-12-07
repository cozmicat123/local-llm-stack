# STATE.md — Low-Heat Local LLM + Decoupled Discord Integration (OnePlus 12 / SD 8 Gen 3)
Next: Phase 2 — Research current unrooted SD 8 Gen 3 LLM runtimes & backends (upstream GitHub/docs + community PoCs for llama.cpp CPU/OpenCL/Vulkan/ggml-hexagon, QNN/HTP, MNN, ExecuTorch, Android hosts), then benchmark viable candidates on-device for idle draw, sustained thermals, TTFT, and tok/s to lock host, backend, engine, and decoupling boundary.

## Confirmed Device & OS (`reports/phase1-probe.txt`)
- Device / SoC: OnePlus 12 (`CPH2573`, `OP595DL1`), Snapdragon 8 Gen 3 (`SM8650`, `pineapple`), Adreno 750, Hexagon CDSP (HTP V75).
- OS / Access: YAAP Vanilla Android 17 (SDK 37, `CP2A.260605.016`), kernel `6.1.177-@932cd4fa`, **unrooted** (`u:r:untrusted_app_27`, no GApps), phone-only Termux.
- Repo: private `github.com/cozmicat123/local-llm-stack`.

## Phase 1 Verified Hardware & Unrooted Access
- **CPU (`phase1-probe.txt`):** 8 cores, 4 readable `cpufreq` clusters: 2x Cortex-A520 (`cpu0-1`, 2265.6 MHz), 3x Cortex-A720 (`cpu2-4`, 3148.8 MHz), 2x Cortex-A720 (`cpu5-6`, 2956.8 MHz), 1x Cortex-X4 (`cpu7`, 3302.4 MHz). ISA on all cores: `asimddp`, `i8mm`, `bf16`, `fphp`, `asimdhp`, `asimdfhm`.
- **RAM / Storage (`phase1-probe.txt`):** `MemTotal` 14.8 GiB, `MemAvailable` ~9.3 GiB (7.5 GiB file cache), 8 GiB swap, 368 GiB free on `/data/user/0`.
- **Sensors & Idle Baseline (`phase1-probe.txt`, `phase1-hw-access.txt`):** All `108/108` `/sys/class/thermal/thermal_zone*` readable unrooted (`tz107` battery, `tz58/59/60` shell_front/frame/back, `tz63` skin-msm-therm, `tz10..29` cpu, `tz41..48` gpu, `tz30..35` nsphvx/nsphmx NPU, `tz3` vbat, `tz4/5` pm8550b-ibat). `/sys/class/power_supply` & `dumpsys` denied. 10s idle baseline: batt `33.9–34.0°C`, shell `33.5–34.1°C`, skin `37.9–39.0°C`, cpu0 `39.2–43.2°C`, gpu0 `38.1–41.3°C`, npu0 `38.6–40.6°C`.
- **Adreno 750 Vulkan (`phase1-hw-access.txt`, `phase1-deep-probe.txt`, `phase1-npu-turnip.txt`):** `/dev/kgsl-3d0` `crw-rw-rw-` (`O_RDWR` OK). System `/system/lib64/libvulkan.so` live: `Adreno (TM) 750`, API `1.3.128` (`3e46547c6d`, `E031.45.02.26`), `fp16=1`, `int8=1`, `dotProd=1`, `subgroupSize=64`, `maxComputeSharedMem=32 KiB`, `maxStorageBuf=128 MiB`, `maxMemAlloc=1024 MiB`, `maxBufferSize=4095 MiB`, dedicated compute queue `[1]`, no `cooperative_matrix`. Termux default loader falls back to CPU `llvmpipe` (must override). Prior 412Banner Turnip `aef7195d4f` exports Android HAL `HMI` only (needs AdrenoTools wrapper such as `pipetto-crypto-vulkan-icd-wrapper`, or Termux `mesa-vulkan-icd-freedreno` 26.3.1).
- **Adreno 750 OpenCL (`phase1-hw-access.txt`, `phase1-deep-probe.txt`):** LIVE & compute kernel verified `PASS` via `/vendor/lib64/libOpenCL.so` (`LD_LIBRARY_PATH=/vendor/lib64`): OpenCL 3.0 (`build 0762.43`), `CU=6`, `global=7602 MiB`, `maxAlloc=1024 MiB`, `local=32 KiB`, `cl_khr_fp16`, `cl_khr_integer_dot_product`, `cl_qcom_dot_product8`, `cl_qcom_bfloat16_product`, `cl_qcom_ml_ops`, `cl_qcom_large_buffer`, `cl_qcom_perf_hint`.
- **Hexagon NPU / CDSP (`phase1-npu-turnip.txt`, `phase1-cdsp-unsigned.txt`):** Direct `/dev/adsprpc-smd` and `/odm/lib64/libQnn*` are SELinux-denied; NNAPI is CPU `nnapi-reference` only. **HOWEVER**, `libcdsprpc.so` (public vendor lib, loaded with `LD_LIBRARY_PATH=/vendor/lib64` or staged copy) opens CDSP domain 3 via HAL (`DspClient.cpp: open_hal_session`), allocates `/dmabuf:system` via `rpcmem_alloc`, accepts `remote_session_control(DSPRPC_CONTROL_UNSIGNED_MODULE=2, CDSP=3) -> 0`, and spawns a live **Unsigned User PD on Hexagon CDSP (`Unsigned:Y`, 24.6 ms init)** unrooted from Termux. Userspace-bundled unsigned NPU runtimes are therefore viable to test in Phase 2.
- **Termux Toolchain (`phase1-probe.txt`, `phase1-cdsp-unsigned.txt`):** `clang 21.1.8`, `cmake 4.5.0`, `ninja 1.13.2`, `python3 3.14.10`, `node 26.13.1`, `rustc 1.100.0`, `openjdk 21.0.13`, `git 2.56.1`, `gh 2.104.0`, `vulkan-headers 1.4.369`. Repo pkgs available: `llama-cpp` (`1.1.1`) + `-backend-vulkan` / `-backend-opencl`, `mesa-vulkan-icd-freedreno` (`26.3.1`), `pipetto-crypto-vulkan-icd-wrapper`, `opencl-vendor-driver`.
- **Aegires Reference (`phase1-probe.txt`):** Verified in `reference/aegires-api/`: `ApiClient.java` (1300L), `GatewayClient.java` (552L), `GatewayZlibStream.java` (47L), `ThreadPage.java` (20L).

## Project Requirements (Constraints Only — Architecture NOT Pre-Decided)
- **Thermal sustainability (Priority #1):** Indefinite operation on realistic chat cadence without thermal climb/throttling; minimal idle power/heat.
- **Model goal:** Best lightweight uncensored/abliterated conversational model within verified thermal & RAM envelope.
- **Modularity & Reproducibility:** Clean decoupling between reusable local LLM setup and Discord chat integration; reproducible private GitHub repo (zero tokens, `.env`, or model weights in git).

## Undecided Choices (All `UNKNOWN` Until Phase 2–3 Evidence)
- Architecture & directory layout: `UNKNOWN`
- Execution host (Termux native vs Android app vs hybrid): `UNKNOWN`
- Compute backend (CPU vs Adreno 750 Vulkan/Turnip/OpenCL vs Hexagon NPU CDSP): `UNKNOWN`
- Inference runtime/engine: `UNKNOWN`
- Decoupling interface / IPC boundary: `UNKNOWN`
- Model, quantization & context limits: `UNKNOWN`
- Discord integration language & account mode: `UNKNOWN`

## Aegires API Reference (`reference/aegires-api/`, Protocol Reference Only)
- `GatewayClient.java`: `wss://gateway.discord.gg/?v=10&encoding=json&compress=zlib-stream`; user (`bot=false`, `CAPABILITIES=1734653`, `OP 14` up to 20 channels) & bot (`bot=true`); `OP 0/1/2/3/6/7/9/10/11/14`, resume, fatal closes `4004`/`4010-4014`, backoff `<=30s` + jitter.
- `GatewayZlibStream.java`: Streaming `Inflater`, 4-byte `00 00 FF FF` frame-end check.
- `ApiClient.java`: `https://discord.com/api/v10`; `Bot ` vs raw user token; safe retries (GET 4x; writes 3x pre-connect only; `429` `Retry-After` capped `8000 ms`); `fetchMessages`, `sendMessage`, `editMessage`, `deleteMessage`, `addReaction`.
- `ThreadPage.java`: Forum thread pagination DTO. (Android `Handler` deps — protocol reference only.)

## Log
- 2026-12-07: Bootstrapped repo (`AGENTS.md`, `STATE.md`, `pack.sh`, `.gitignore`).
- 2026-12-07: Completed Phase 1 unrooted device/permission probe (`reports/phase1-*.txt`): verified CPU ISA/cpufreq, 108/108 thermal zones + idle baseline, live Adreno 750 system Vulkan & OpenCL compute, live unrooted Hexagon CDSP Unsigned PD via HAL, Termux toolchain, and `reference/aegires-api/`.
