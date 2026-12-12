# STATE.md — local-llm-stack
Active Phase: Maintenance / Idle — Phases 0–3 complete and merged to `main` (HARD STOP: ask owner for next objective before starting a new phase)
Next: Confirm what the owner wants to work on next (or operate on demand via `bot start|stop|restart|status|logs`).
Stop When: Owner defines a scoped next phase and `Active Phase` / `Next` / `Stop When` are updated in `STATE.md` (or current maintenance task is verified, committed, and packed).

## Setup, Targets & Pins
- **Repo:** `~/local-llm-stack` (branch `dev`, default `main`) = `https://github.com/cozmicat123/local-llm-stack` (private)
- **Pack output:** `/sdcard/Download/pack-local-llm-stack.txt` (generated via `./pack.sh`)
- **Dev machine:** OnePlus 12 (`CPH2573`), YAAP Vanilla Android 17 (SDK 37, no GApps), unrooted Termux-only, daily KProfiles: Battery.
- **Project target:** Personal — this OnePlus 12 (`SM8650`, Adreno 750, Hexagon CDSP HTP v75).
- **Upstream / Reference Pins:**
  - `ggml-org/llama.cpp` `b13043` (`6606b17dd`, `llama-b13043-bin-android-arm64-snapdragon.tar.gz`)
  - `mradermacher/Qwen3.5-9B-The-Defiant-Fable-DARK-ROAST-Uncensored-Heretic-NEO-IMATRIX-MAX-MTP-i1-GGUF` (`i1-IQ4_NL`, `5.17 GiB`, alias `dark-roast-9b`, sha256 `6b33a1aa558a213ea38f2ab2e804dc2b5e2ebd3e28c336cb474507d4a7f01280`)
  - `reference/aegires-api/` (`Curione23/Aegires` @ `e7b2ae230d00cd0f54df38084f28312d2f12c940`)
  - `agent-kit` templates synced @ `1b909c8` (`AGENTS.md`, `STATE.md`, `pack.sh`, `run.sh`)

## Locked Architecture & Invariants
- **`llm/` (Standalone OpenAI HTTP Daemon):** `127.0.0.1:18080` (`/health`, `/v1/models`, `/v1/chat/completions`), zero Discord coupling, pure Hexagon NPU 2-session layer split (`HTP0:0,HTP0:1`, `-sm layer`, `-ngl 99`, `-lm none`, `--no-host`, `-fa on`), non-thinking (`-c 4096 --parallel 1 --reasoning off --reasoning-budget 0`, `temp=0.7`, `top_p=0.85`, `top_k=20`, `min_p=0.05`, `repeat_penalty=1.0`, `presence_penalty=0.5`), optional gitignored `llm/local.json`, managed by `llm/install.py` + `llm/llmctl.py` (`status` queries live `/v1/models`).
- **`discord/` plumbing (LOCKED):** `discord/lib/{gateway,zlib_stream,api,super_properties,thermal}.mjs` + `discord/discordctl.mjs` (zero-dependency Node v26+, Gateway v10 `zlib-stream` + REST v10 verified against `reference/aegires-api/`).
- **`discord/` bot brain (Hardened & Verified):** Static KV-cacheable system prompt (`config.mjs`, `llm_client.mjs` with `enable_thinking: false`, `min_p`, optional gitignored `LLM_FEW_SHOT_FILE` off by default); isolated explicit reply chains + chronological `record()` (`context.mjs`: `maxChainTurns=4`, standalone `maxRecentMessages=2`, `bgTtlMs=45000`, clean `@handle` resolution); `_shouldRespond()` ping-routing fix, multi-user busy-queue handoff, error cooldown rollback, sent-ID echo dedupe, silent AutoMod/deleted-target logging, and `AEG1:` E2EE skip (`bot.mjs`).
- **`stackctl.sh`:** Unified on-demand wrapper symlinked to `$PREFIX/bin/bot` (`bot start|stop|restart|status|logs`) plus `bot-*` aliases in `~/.bashrc`.

## File Map (compact)
- `stackctl.sh`: Unified idempotent `start|stop|restart|status|logs` wrapper for `llm/` + `discord/`.
- `llm/`: `manifest.json`, `install.py`, `llmctl.py`, `README.md` (standalone Hexagon NPU HTTP server).
- `discord/`: `.env.example`, `README.md`, `bot.mjs`, `discordctl.mjs`, `verify.mjs`, `lib/{config,super_properties,zlib_stream,api,gateway,llm_client,thermal,context}.mjs`.
- `pack.sh`, `run.sh`, `HANDOFF.md`, `reference/aegires-api/`, `reports/`: Agent-kit pack/runner helpers, handoff guide, protocol reference, and verified reports.

## Decision Log & Dead Ends (do not retry failed paths)
| Decision | Why (with evidence) | Dead Ends Ruled Out |
| --- | --- | --- |
| `Defiant-Fable-DARK-ROAST` `9B` (`i1-IQ4_NL`, `5.17 GiB`) on `HTP0:0,HTP0:1` | Passed `verify.mjs` & live `#wastelands` (`9.56s` boot, `6.5–7.0 t/s`, `4.45 GiB` avail RAM, `batt 32.6–33.9°C`, `npu0 42–50°C`) | `HauhauCS/Qwen3.5-9B` (polite cloud-AI cadence), `Impish_Mind_8B` (weak multi-turn identity/pings), 12B+ (exceeds daily Android RAM), OpenCL/CPU (thermal spike) |
| Minimal prompt-only default (`LLM_FEW_SHOT_FILE=""`) | A/B test on `DARK-ROAST` kept natural banter without hostility or identity drift; loader kept for local opt-in | Aggressive few-shot with real channel handles (hostility + speaker confusion) |
| Isolated reply chains + chronological `record()` | Stopped cross-topic bleed and prevented old referenced-message timestamps from truncating recent chat | Implicit stitching across explicit reply chains; unsorted `record()` append |

## Verified Facts (checked on source/device — do not re-research)
- **Device & tools (`reports/phase1-*.txt`):** SD 8 Gen 3, `14.8 GiB` RAM, `108/108` thermal zones (`tz107` batt, `tz63` skin, `tz30` npu0), unrooted Hexagon CDSP domain 3 Unsigned PD; `python3 3.14.10`, `node 26.13.1`, `git 2.56.1`, `gh 2.104.0`.
- **9B NPU baseline (`reports/phase2-qwen35-9b-sustained-10m.txt`):** `Qwen3.5-9B` passed 10m sustained gate on `HTP0:0,HTP0:1`; `dark-roast-9b` boots in `9.56s` (`~675 MiB` RSS), `6.5–7.0 t/s`, `think_leaks=0`.
- **Verification & release (`403b1f1`):** `node discord/verify.mjs` PASS (`dark-roast-9b`, `batt=32.9°C`, `skin=33.6°C`, `npu0=44.9°C`); `bot stop`/`start`/idempotent `start`/`status` PASS live; unused GGUFs (`~12.3 GiB`) and scratch reports pruned.

## Milestones & Open Items
- [x] Phase 0: Targeted `discord/` Audit & Rework Gate (2026-12-12)
- [x] Phase 1: Clean `discord/` Bot Brain Rebuild (2026-12-12)
- [x] Phase 2: `dark-roast-9b` Upgrade, Live E2E & Code Hardening (2026-12-12)
- [x] Phase 3: Hygiene Audit, `stackctl.sh` + `bot` Aliases, Docs, `HANDOFF.md`, Merge `dev` -> `main` (2026-12-12)
- **Open items / Untested:** None (awaiting next owner task).

## Log
- 2026-12-12: Completed Phases 0–3, merged `dev` -> `main` (`403b1f1`), and pushed.
- 2026-12-12: Synced `AGENTS.md`, `STATE.md`, `pack.sh`, and `run.sh` to `agent-kit` @ `1b909c8`.
