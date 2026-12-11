# STATE.md — local-llm-stack
Next: Phase 0 Step 1 — Wipe and rebuild /sdcard/Download/audit/ with a zero-truncation audit of all discord/ source files (strictly excluding .env/secrets) plus llm/llmctl.py, llm/manifest.json, git status, and recent git log (logging via fail-safe trap to .cache/ + /sdcard/Download/out-local-llm-stack.txt), and ask the owner focused plain-English questions on the exact Discord bugs and unwanted behaviors before deciding drop-list + refactor vs. rebuild.

## Setup, Targets & Pins
- **Repo:** `~/local-llm-stack` (branch `dev`, default `main`) = `https://github.com/cozmicat123/local-llm-stack` (private)
- **Pack output:** `/sdcard/Download/pack-local-llm-stack.txt` (generated via `./pack.sh`)
- **Rolling log output:** `/sdcard/Download/out-local-llm-stack.txt`
- **Dev machine:** OnePlus 12 (`CPH2573`), YAAP Vanilla Android 17 (SDK 37, no GApps), unrooted Termux-only, daily KProfiles: Battery.
- **Project target:** Personal — this exact OnePlus 12 (`SM8650`, Adreno 750, Hexagon CDSP HTP v75).
- **Verified Pins:**
  - `ggml-org/llama.cpp` `b13043` (`6606b17dd`, `llama-b13043-bin-android-arm64-snapdragon.tar.gz`)
  - `HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive` (`Q4_K_M`, 4.21B, alias `qwen3.5-4b`)
  - `reference/aegires-api/` (`Curione23/Aegires` @ `e7b2ae230d00cd0f54df38084f28312d2f12c940`)

## Locked Architecture & Invariants
- **`llm/` (LOCKED — do NOT re-probe or re-benchmark unless Phase 0 proves a defect or changes runtime/model/context/flags):** Standalone OpenAI HTTP daemon on `127.0.0.1:18080` (`/health`, `/v1/models`, `/v1/chat/completions`), zero Discord coupling, pure Hexagon NPU `HTP0` (`libggml-htp-v75.so`, unsigned CDSP PD via `/vendor/lib64/libcdsprpc.so`), non-thinking flags (`-c 4096 --parallel 1 --reasoning off --reasoning-budget 0`, `temp=0.7`, `top_p=0.8`, `top_k=20`), optional gitignored `llm/local.json` overrides, managed via `llm/install.py` + `llm/llmctl.py`.
- **`discord/` (UNLOCKED — primary target of Phase 0 audit):** Must remain decoupled (talks strictly over `LLM_BASE_URL`), zero-telemetry, lightweight, protocol-accurate to `reference/aegires-api/` user-account mode (raw token in gitignored `discord/.env`). Architecture, feature set, prompt/context pipeline, and refactor-vs-rebuild choice will be locked only after Phase 0.

## File Map (compact)
- `llm/`: `manifest.json`, `install.py`, `llmctl.py`, `README.md` (locked standalone daemon).
- `discord/`: `.env.example`, `README.md`, `bot.mjs`, `discordctl.mjs`, `verify.mjs`, `lib/{config,super_properties,zlib_stream,api,gateway,llm_client,thermal,context}.mjs` (exact current tree to verify in Phase 0).
- `reference/aegires-api/`, `reports/`: read-only protocol reference & prior verified probe/thermal reports.

## Decision Log & Dead Ends (do not retry failed paths)
| Decision | Why (with evidence) | Dead Ends Ruled Out |
| --- | --- | --- |
| Keep pure Hexagon `HTP0` + `llm/` locked | Passed 10m sustained gate (`reports/phase3-qwen35-4b-sustained.txt`, `reports/phase4-llm-verify.txt`) | Hybrid CPU/GPU+NPU rejected for heat/CPU; redoing full hardware/thermal probes from scratch wastes time |
| Simplify for 4B model intelligence | Owner reports over-stuffed Discord features/prompts cause meltdowns & dumb replies | Stacking duct-tape workarounds or extra prompt scaffolding on top of messy code |

## Verified Facts (checked on source/device — do not re-research)
- **Hardware & OS (`reports/phase1-probe.txt`, `phase1-hw-access.txt`, `phase1-cdsp-unsigned.txt`):** SD 8 Gen 3 (`2x A520`, `5x A720`, `1x X4`), `14.8 GiB` RAM (~9.3–9.5 GiB free), `108/108` thermal zones (`tz107` batt, `tz63` skin, `tz30` npu0), unrooted Vulkan 1.3 / OpenCL 3.0 / Hexagon CDSP domain 3 Unsigned PD; `python3 3.14.10`, `node 26.13.1`, `git 2.56.1`, `gh 2.104.0`.
- **`llm/` baseline (`reports/phase3-qwen35-4b-sustained.txt`, `phase4-llm-verify.txt`, `phase6-clean-resetup.txt`):** `5.55s` cold start (`631 MiB` RSS), `0.00%` idle CPU, 10m sustained `1.62%` CPU / `647 ms` TTFT / `12.66 t/s` / `batt 32.3->32.0°C` / `skin pk 43.4°C` / `npu0 pk 74.9°C` / `think_leaks=0`; `proc.poll()` startup race fixed (`54639fd`).
- **Reported `discord/` symptoms (leads to diagnose in Phase 0 — verify in code/logs):** Rushed code; context overload; bot meltdowns; unprompted emoji spam & out-of-context message reactions; broken user mentions; sudden drops in intelligence/coherence suspected from excessive/impractical features and prompt clutter.

## Milestones & Open Items
- [ ] Phase 0: Targeted `discord/` Audit, Symptom Interview & Drop/Refactor/Rebuild Verdict
- [ ] Phase 1: Clean `discord/` Rework (& Targeted `llm/` Fixes Only If Proven)
- [ ] Phase 2: Live End-to-End Verification & Failure-Mode Testing
- [ ] Phase 3: Hygiene Audit, `README.md` + `HANDOFF.md`, Merge `dev` -> `main`
- **Open items / Untested:** Zero-truncation audit of current `discord/` tree + live logs, owner symptom interview, and Phase 0 Go/No-Go sign-off.

## Log
- 2026-12-12: Switched repo to latest `agent-kit` templates on branch `dev`; locked verified `llm/` baseline to avoid redundant re-testing and focused Phase 0 on auditing/reworking `discord/`.
