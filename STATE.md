# STATE.md — Low-Heat Local LLM + Decoupled Discord Integration (OnePlus 12 / SD 8 Gen 3)
Next: Phase 1 — Run unrooted device/permission probe on YAAP Vanilla (CPU ISA/cores, free RAM, readable thermal/battery sensors, Vulkan/Turnip/OpenCL access, Hexagon NPU FastRPC/QNN access, Termux toolchain) and verify `reference/aegires-api/`.

## Confirmed Device & Prior Verified Artifacts
- Device / SoC: OnePlus 12 (`CPH2573`, `waffle`), Snapdragon 8 Gen 3, Adreno 750 (`FD750`, `a7xx_gen3`), Hexagon NPU.
- OS / Access: YAAP Vanilla (de-Googled, no GApps), **unrooted**, ~12–13 GB RAM free after Android OS usage.
- Workflow: Phone-only (Termux, no PC). Repo target: private GitHub repo `local-llm-stack`.
- Prior Verified GPU Artifact (`turnip-audit-a750`, 2026-12-07): `/sdcard/Download/turnip-candidates/Turnip-v27.0.0-20261205-r4-Banners-AIO.zip` (`Mesa 27.0.0-devel`, `aef7195d4f`, Vulkan `1.4.368`, `177` exts, `maxComputeSharedMemorySize=32768`, `subgroupSize=128`, includes upstream `f0bc8697` signed 4x8 int dot product acceleration on `a7xx_gen3`). Whether Turnip, system Vulkan, OpenCL, CPU, or Hexagon NPU is viable/best for local LLM without root is `UNKNOWN` until Phase 1–2 probes.

## Project Requirements (Constraints Only — Architecture NOT Pre-Decided)
- **Thermal sustainability (Priority #1):** Must run indefinitely on realistic chat cadence without heating up or thermal throttling; minimal idle power/heat when chat is quiet. Baseline ambient/idle sensors in Phase 1.
- **Model goal:** Best lightweight uncensored / abliterated conversational model fitting the verified thermal and RAM budget.
- **Modularity constraint:** Clean, non-spaghetti separation between the reusable local LLM setup and the Discord channel chat integration so the LLM setup can serve other purposes later without rewriting the project.
- **Reproducibility:** Clean setup scripts committed to private GitHub repo (no tokens, `.env`, or model weights in git).

## Undecided Choices (All `UNKNOWN` Until Probed & Researched)
- Architecture & directory layout: `UNKNOWN`
- Execution host (Termux native vs Android app vs hybrid): `UNKNOWN`
- Compute backend (CPU vs Adreno 750 Vulkan/Turnip/OpenCL vs Hexagon NPU): `UNKNOWN`
- Inference runtime/engine: `UNKNOWN`
- Decoupling interface / IPC boundary: `UNKNOWN`
- Model, quantization & context limits: `UNKNOWN`
- Discord integration language & account mode: `UNKNOWN`

## Aegires API Reference (`reference/aegires-api/`, Summarized From Attached Files)
- `GatewayClient.java`: `wss://gateway.discord.gg/?v=10&encoding=json&compress=zlib-stream`; supports user (`bot=false`, Android `SuperProperties`, `CAPABILITIES=1734653`, `OP 14` guild/channel subscribe up to 20 channels) & bot (`bot=true`); handles `OP 0/1/2/3/6/7/9/10/11/14`, resume (`session_id`, `resume_gateway_url`, `lastSeq`), fatal close codes `4004`/`4010-4014`, exponential backoff (`<=30s`) + jitter.
- `GatewayZlibStream.java`: Streaming `Inflater`, rolling 4-byte `00 00 FF FF` frame-end check across split chunks.
- `ApiClient.java`: `https://discord.com/api/v10`; detects `Bot ` prefix vs raw user token; headers `Authorization`, `User-Agent`, `X-Super-Properties`, `X-Discord-Locale`, `X-Discord-Timezone`; safe retries (GET up to 4x; writes up to 3x ONLY on pre-connect errors, never on read timeout; `429` honors `Retry-After` capped at `8000 ms`); methods include `fetchMessages`, `sendMessage` (with `message_reference`), `editMessage`, `deleteMessage`, `addReaction`.
- `ThreadPage.java`: Forum thread pagination DTO (`threads`, `hasMore`, `nextOffset`, `totalResults`).
- Note: Aegires classes depend on Android `Handler` and `a.b.util.{SuperProperties,PermissionUtil}` — reference protocol only, not standalone CLI code.

## Log
- 2026-12-07: Bootstrapped `AGENTS.md`, `STATE.md`, `pack.sh`, `.gitignore` and initialized private GitHub repo `local-llm-stack`.
