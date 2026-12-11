# STATE.md — local-llm-stack
Next: Phase 0 Step 1 — Bundle a zero-truncation full-repo audit of ~/local-llm-stack (git status, recent log, tree, and all tracked/local source files in llm/ and discord/, strictly excluding .env/secrets/binaries) into /sdcard/Download/audit/, and ask the owner in plain English what bugs or messy behavior they are hitting in real use before deciding fix vs. refactor vs. rebuild.

## Setup, Targets & Pins
- **Repo:** `~/local-llm-stack` (branch `dev`, default `main`) = `https://github.com/cozmicat123/local-llm-stack` (private)
- **Pack output:** `/sdcard/Download/pack-local-llm-stack.txt` (generated via `./pack.sh`)
- **Dev machine:** OnePlus 12 (`CPH2573`), YAAP Vanilla Android 17 (SDK 37, no GApps), unrooted Termux-only, daily KProfiles preset: Battery.
- **Project target:** Personal — this exact OnePlus 12 (`CPH2573`, Snapdragon 8 Gen 3 `SM8650`, Adreno 750, Hexagon CDSP HTP v75).
- **Current Repo Pins (legacy — re-verify in Phase 0):**
  - `ggml-org/llama.cpp` `b13043` (`6606b17dd`, `llama-b13043-bin-android-arm64-snapdragon.tar.gz`)
  - `HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive` (`Q4_K_M`, 4.21B)
  - `reference/aegires-api/` (`Curione23/Aegires` @ `e7b2ae230d00cd0f54df38084f28312d2f12c940`)

## Locked Architecture & Invariants
- *(Pending Phase 0 Full Audit & Fix-vs-Refactor-vs-Rebuild Go/No-Go verdict.)*

## File Map (compact)
- *(To be verified from live repo tree in Phase 0; legacy top-level dirs: `llm/`, `discord/`, `reference/aegires-api/`, `reports/`.)*

## Decision Log & Dead Ends (do not retry failed paths)
| Decision | Why (with evidence) | Dead Ends Ruled Out |
| --- | --- | --- |
| Keep pure Hexagon NPU `HTP0` as baseline to beat | Passed prior 10m thermal gate (`reports/phase3-qwen35-4b-sustained.txt`); re-evaluate only if Phase 0 finds a better upstream option | Hybrid CPU/GPU+NPU rejected earlier for thermal/CPU overhead |

## Verified Facts (checked on source/device — do not re-research)
- Device & OS (`reports/phase1-probe.txt`, `reports/phase1-hw-access.txt`): OnePlus 12 (`CPH2573`), SD 8 Gen 3 (`2x A520`, `5x A720`, `1x X4`), `14.8 GiB` RAM (~9.3–9.5 GiB free), YAAP Vanilla Android 17 unrooted (`u:r:untrusted_app_27`), `108/108` thermal zones readable (`tz107` batt, `tz63` skin, `tz30` npu0).
- Accelerators (`reports/phase1-npu-turnip.txt`, `reports/phase1-cdsp-unsigned.txt`): Adreno 750 Vulkan 1.3.128 & OpenCL 3.0 live unrooted; Hexagon CDSP domain 3 opens Unsigned User PD unrooted via `/vendor/lib64/libcdsprpc.so`.
- Toolchain (`reports/phase1-probe.txt`): `python3 3.14.10`, `node 26.13.1`, `clang 21.1.8`, `cmake 4.5.0`, `git 2.56.1`, `gh 2.104.0`.
- Current codebase health: **UNAUDITED / REPORTED BUGGY** — owner reports the stack is messy and buggy; treat all legacy `llm/` and `discord/` code and prior verification claims as suspect until audited and re-tested live.

## Milestones & Open Items
- [ ] Phase 0: Full Codebase Audit, Live Diagnostics & Fix-vs-Refactor-vs-Rebuild Verdict
- [ ] Phase 1: `llm/` Core Stabilization / Rework & Thermal Gate
- [ ] Phase 2: `discord/` Bridge Stabilization / Rework & Protocol Verification
- [ ] Phase 3: End-to-End Integration & Soak Hardening
- [ ] Phase 4: Clean-Clone Audit, `README.md` + `HANDOFF.md`, Merge `dev` -> `main`
- **Open items / Untested:** Full source inspection of `llm/` and `discord/`, live failure/log capture, and architecture decision (fix vs. refactor vs. rebuild).

## Log
- 2026-12-12: Switched repo workflow to `agent-kit` templates on branch `dev` for Phase 0 audit & rework gate (legacy `AGENTS.md`/`STATE.md` remain intact in `main` history).
