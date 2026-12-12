# STATE.md — local-llm-stack
Active Phase: Phase 5 — Live E2E Verification, Docs & Merge to `main`
Next: Run live E2E verification in both `cloud` (`bot start cloud`, native Google AI Studio) and `local` (`bot start local`, Hexagon NPU `dark-roast-9b`) modes, update `discord/README.md` & `HANDOFF.md`, decide on `gemini` reference branch cleanup, and merge `dev` -> `main`.
Stop When: Live E2E passes in both `cloud` and `local` modes, docs & `HANDOFF.md` are updated, `dev` is merged cleanly into `main` & pushed, `STATE.md` reflects completion, and `./pack.sh` is run.

## Setup, Targets & Pins
- **Repo:** `~/local-llm-stack` (branch `dev`, default `main`; old Claude prototype kept unmerged on `gemini` for reference only) = `https://github.com/cozmicat123/local-llm-stack` (private)
- **Pack output:** `/sdcard/Download/pack-local-llm-stack.txt` (generated via `./pack.sh`)
- **Dev machine:** OnePlus 12 (`CPH2573`), YAAP Vanilla Android 17 (no GApps), unrooted Termux-only.
- **Project target:** Personal — this OnePlus 12 (`SM8650`, Adreno 750, Hexagon CDSP HTP v75).
- **Upstream / Reference Pins:** `llama.cpp` `b13043`; `dark-roast-9b` (`i1-IQ4_NL`, `5.17 GiB`, sha256 `6b33a1aa...`); `reference/aegires-api/` (`e7b2ae2`); `agent-kit` starter (`2026-12-12T10:33:23Z`, `pack.sh=5baf3f33`, `run.sh=8519b890`).

## Locked Architecture & Invariants
- **`llm/` (UNTOUCHED):** Standalone OpenAI HTTP daemon on `127.0.0.1:18080`, pure Hexagon NPU 2-session split (`HTP0:0,HTP0:1`, `dark-roast-9b`), managed by `llm/install.py` + `llm/llmctl.py`.
- **`discord/` plumbing (UNTOUCHED):** Zero-dependency Node v26+ Gateway v10 (`zlib-stream`) + REST v10 (`api.mjs` with `fetchGuildEmojis` + `addReaction` matching `reference/aegires-api/`).
- **Dual-Backend Architecture (IMPLEMENTED & VERIFIED on `dev`):**
  - **Local backend (`discord/lib/local_backend.mjs`):** Preserves verified Phase 2 `dark-roast-9b` pipeline 100% intact (reply-chain-first memory, strict alternation, static KV prompt, zero emoji/reactions, NPU thermal gate, single-slot per-channel queue).
  - **Cloud backend (`discord/lib/cloud_client.mjs`, `cloud_guards.mjs`, `cloud_backend.mjs`):** Direct Google AI Studio native `v1beta/models/{model}:generateContent` client (`x-goog-api-key`, `safetySettings=OFF`, explicit `thinkingConfig`, thought-part stripping, per-model cooldowns on `429`/`404`/`5xx`, `401` fast-fail); multi-person `#N @handle` transcript, per-person queue slots, `isHeavy()` reply-chain router, `MeltdownGuard`, optional `EmojiGuard`, skips NPU thermal gate.
  - **Persona & Identity:** Gitignored `discord/prompt.local.txt` & `discord/prompt.cloud.txt` (with fallback to `discord/prompt.env`), runtime `@handle` & optional `CLOUD_OWNER_HANDLE` awareness.
- **`stackctl.sh` (`bot`):** Side-by-side `bot start|restart [local|cloud]`, `bot stop|status|logs`, persistent `bot mode [local|cloud]` (`discord/mode.env`), named API key switcher `bot key <list|use|add|rm>` (`discord/keys.env`, auto-migrated from `discord/gemini.env`), `termux-wake-lock` in cloud mode, plus `bot-mode`/`bot-key` aliases in `~/.bashrc`.

## File Map (compact)
- `stackctl.sh`: Unified local+cloud controller (`bot`) with `mode` and `key` subcommands.
- `llm/`: `manifest.json`, `install.py`, `llmctl.py`, `README.md`.
- `discord/`: `.env.example`, `README.md`, `bot.mjs`, `discordctl.mjs`, `verify.mjs`, `lib/{api,config,context,gateway,llm_client,local_backend,cloud_client,cloud_guards,cloud_backend,super_properties,thermal,zlib_stream}.mjs`.
- `pack.sh`, `run.sh`, `HANDOFF.md`, `reference/aegires-api/`, `reports/`: Kit scripts, handoff guide, protocol ref, verified reports.

## Decision Log & Dead Ends (do not retry failed paths)
| Decision | Why (with evidence) | Dead Ends Ruled Out |
| --- | --- | --- |
| `dark-roast-9b` (`i1-IQ4_NL`) on `HTP0:0,HTP0:1` | Passed `verify.mjs` & live chat (`9.56s` boot, `6.5–7.0 t/s`, `batt 32.6–33.9°C`, `npu0 42–50°C`) | `HauhauCS/Qwen3.5-9B`, `Impish_Mind_8B`, 12B+, OpenCL/CPU |
| Clean rebuild from `main` with separate local & cloud backends | Avoided `gemini` branch's tangled `if (cloud)` forks; `verify.mjs` passes both local & cloud suites | Patching `gemini` branch directly; sharing one tangled prompt/queue path across 9B local & cloud |
| Native Google AI Studio `v1beta` `generateContent` API | Live probes proved `740–1231ms` casual (`MINIMAL`) & `3947ms` smart (`LOW`) with `safety=OFF` & zero thought leaks | `/v1beta/openai` wrapper (27–63s stalls); `gemini-3.8-flash`/`3.7-flash` on `MINIMAL` (`HTTP 400`); `gemini-2.5-flash-lite` (`HTTP 404`); `gemma-4` as primary; `maxOutputTokens < 512` with thinking > `MINIMAL` |

## Verified Facts (checked on source/device — do not re-research)
- **Device (`reports/phase1-*.txt`):** SD 8 Gen 3, `14.8 GiB` RAM, `tz107` batt / `tz63` skin / `tz30` npu0, unsigned CDSP PD; `python3 3.14.10`, `node 26.13.1`, `git 2.56.1`.
- **9B NPU (`403b1f1`):** Passed 10m sustained gate on `HTP0:0,HTP0:1` & `verify.mjs`; `dark-roast-9b` boots in `9.56s`, `think_leaks=0`.
- **Phase 4 Verification (2026-12-12):** `node discord/verify.mjs` PASSED (`local_backend_source=mock_openai`, native `v1beta` cloud mock with `429` fallback, `401` fast-fail, `safetySettings=OFF`, thought stripping, `isHeavy`, `EmojiGuard`, `MeltdownGuard`, NPU thermal-gate bypass).
- **Local runtime files present (gitignored, keep intact):** `discord/.env`, `discord/keys.env` (`chmod 600`, migrated `default` key), `discord/gemini.env`, `discord/prompt.env`.

## Milestones & Open Items
- [x] Phase 0–3: Audited/rebuilt `discord/` local brain, upgraded to `dark-roast-9b`, added `stackctl.sh`, merged `dev` -> `main` (`403b1f1`, 2026-12-12)
- [x] Phase 4: Implemented clean dual-backend local+cloud architecture, `bot mode`/`bot key`, persona/prompt hygiene, and extended `discord/verify.mjs` on `dev` (2026-12-12)
- [ ] Phase 5: Live E2E verification (both `cloud` & `local` modes), update `discord/README.md` & `HANDOFF.md`, `gemini` branch cleanup decision, merge `dev` -> `main`
- **Open items / Untested:** Live Discord E2E in `cloud` mode with real Google AI Studio API and `local` mode regression check on `dev`.

## Log
- 2026-12-12: Completed Phases 0–3 (`403b1f1`), synced `agent-kit` starter (`b240e2d`).
- 2026-12-12: Completed Phase 4 dual-backend rebuild (`local_backend`, `cloud_client`, `cloud_guards`, `cloud_backend`, `bot mode`/`bot key`, extended `verify.mjs` PASS) on `dev`.
