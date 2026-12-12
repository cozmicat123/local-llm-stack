# STATE.md — local-llm-stack
Active Phase: Maintenance / Idle — Phases 0–3 merged to `main` (HARD STOP: confirm next task before starting a new phase)
Next: Ask owner what to work on next (or operate on demand via `bot start|stop|restart|status|logs`).
Stop When: Next phase is scoped in `STATE.md` (or current maintenance task is verified, committed, and packed).

## Setup, Targets & Pins
- **Repo:** `~/local-llm-stack` (branch `dev`, default `main`) = `https://github.com/cozmicat123/local-llm-stack` (private)
- **Pack output:** `/sdcard/Download/pack-local-llm-stack.txt` (generated via `./pack.sh`)
- **Dev machine:** OnePlus 12 (`CPH2573`), YAAP Vanilla Android 17 (no GApps), unrooted Termux-only.
- **Project target:** Personal — this OnePlus 12 (`SM8650`, Adreno 750, Hexagon CDSP HTP v75).
- **Upstream / Reference Pins:** `llama.cpp` `b13043`; `dark-roast-9b` (`i1-IQ4_NL`, `5.17 GiB`, sha256 `6b33a1aa...`); `reference/aegires-api/` (`e7b2ae2`); `agent-kit` starter (`2026-12-12T10:33:23Z`, `pack.sh=5baf3f33`, `run.sh=8519b890`).

## Locked Architecture & Invariants
- **`llm/`:** Standalone OpenAI HTTP daemon on `127.0.0.1:18080`, zero Discord coupling, pure Hexagon NPU 2-session split (`HTP0:0,HTP0:1`, `-sm layer`, `--no-host`, `-fa on`, `--reasoning off`, `temp=0.7`, `top_p=0.85`, `top_k=20`, `min_p=0.05`, `repeat_penalty=1.0`, `presence_penalty=0.5`), managed by `llm/install.py` + `llm/llmctl.py`.
- **`discord/` plumbing:** Zero-dependency Node v26+ Gateway v10 (`zlib-stream`) + REST v10 verified against `reference/aegires-api/`.
- **`discord/` brain:** Static KV-cacheable system prompt, isolated explicit reply chains (`maxChainTurns=4`), chronological `record()`, standalone recent context (`maxRecentMessages=2`, `bgTtlMs=45s`), ping-routing + multi-user busy-queue handoff, error cooldown rollback, silent AutoMod/deleted-target logging, `AEG1:` E2EE skip.
- **`stackctl.sh`:** Unified idempotent controller symlinked to `$PREFIX/bin/bot` (`bot start|stop|restart|status|logs`) + `bot-*` aliases in `~/.bashrc`.

## File Map (compact)
- `stackctl.sh`: On-demand `start|stop|restart|status|logs` wrapper for `llm/` + `discord/`.
- `llm/`: `manifest.json`, `install.py`, `llmctl.py`, `README.md`.
- `discord/`: `.env.example`, `README.md`, `bot.mjs`, `discordctl.mjs`, `verify.mjs`, `lib/*.mjs`.
- `pack.sh`, `run.sh`, `HANDOFF.md`, `reference/aegires-api/`, `reports/`: Kit scripts, handoff guide, protocol ref, verified reports.

## Decision Log & Dead Ends (do not retry failed paths)
| Decision | Why (with evidence) | Dead Ends Ruled Out |
| --- | --- | --- |
| `dark-roast-9b` (`i1-IQ4_NL`) on `HTP0:0,HTP0:1` | Passed `verify.mjs` & live chat (`9.56s` boot, `6.5–7.0 t/s`, `4.45 GiB` free RAM, `batt 32.6–33.9°C`, `npu0 42–50°C`) | `HauhauCS/Qwen3.5-9B` (polite AI cadence), `Impish_Mind_8B` (weak multi-turn), 12B+ (RAM ceiling), OpenCL/CPU (thermals) |
| Minimal prompt-only default (`LLM_FEW_SHOT_FILE=""`) | A/B test kept natural banter without hostility or speaker mixups; loader retained for local opt-in | Aggressive few-shot using real channel handles |
| Isolated reply chains + chronological `record()` | Eliminated cross-topic bleed and old referenced-timestamp truncation | Implicit stitching across explicit reply chains; unsorted `record()` append |

## Verified Facts (checked on source/device — do not re-research)
- **Device (`reports/phase1-*.txt`):** SD 8 Gen 3, `14.8 GiB` RAM, `tz107` batt / `tz63` skin / `tz30` npu0, unsigned CDSP PD; `python3 3.14.10`, `node 26.13.1`, `git 2.56.1`.
- **9B NPU (`reports/phase2-qwen35-9b-sustained-10m.txt`):** Passed 10m sustained gate on `HTP0:0,HTP0:1`; `dark-roast-9b` boots in `9.56s` (`~675 MiB` RSS), `think_leaks=0`.
- **Release (`403b1f1`):** `node discord/verify.mjs` PASS (`dark-roast-9b`, `batt=32.9°C`, `npu0=44.9°C`); `bot start/stop/status` PASS live; unused GGUFs (`~12.3 GiB`) and scratch reports pruned.

## Milestones & Open Items
- [x] Phase 0–1: Audited & rebuilt `discord/` bot brain (2026-12-12)
- [x] Phase 2: Upgraded to `dark-roast-9b`, verified E2E & hardened brain/daemon (2026-12-12)
- [x] Phase 3: Added `stackctl.sh` (`bot`), cleaned storage, updated docs + `HANDOFF.md`, merged `dev` -> `main` (2026-12-12)
- **Open items / Untested:** None.

## Log
- 2026-12-12: Completed Phases 0–3, merged `dev` -> `main` (`403b1f1`), pushed.
- 2026-12-12: Synced `AGENTS.md`, `STATE.md`, `pack.sh`, and `run.sh` verbatim onto latest `agent-kit` starter (`2026-12-12T10:33:23Z`).
