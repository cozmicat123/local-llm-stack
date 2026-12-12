# STATE.md — local-llm-stack
Active Phase: Phase 4 — Clean Dual-Backend Rebuild (Local Hexagon NPU + Native Google AI Studio Cloud)
Next: Build modular local/cloud backends on `dev` from clean `main` (`b240e2d`, keeping `llm/` & Discord plumbing untouched), add `bot mode`/`bot key` switching + concise owner-aware cloud persona, and pass extended `discord/verify.mjs` (local + cloud).
Stop When: Phase 4 implementation passes syntax checks and extended `discord/verify.mjs` (both local and cloud mocks), committed & pushed on `dev`, `STATE.md` advanced to Phase 5 (live E2E + docs + merge), and `./pack.sh` run.

## Setup, Targets & Pins
- **Repo:** `~/local-llm-stack` (branch `dev`, default `main`; old Claude prototype kept unmerged on `gemini` for reference only) = `https://github.com/cozmicat123/local-llm-stack` (private)
- **Pack output:** `/sdcard/Download/pack-local-llm-stack.txt` (generated via `./pack.sh`)
- **Dev machine:** OnePlus 12 (`CPH2573`), YAAP Vanilla Android 17 (no GApps), unrooted Termux-only.
- **Project target:** Personal — this OnePlus 12 (`SM8650`, Adreno 750, Hexagon CDSP HTP v75).
- **Upstream / Reference Pins:** `llama.cpp` `b13043`; `dark-roast-9b` (`i1-IQ4_NL`, `5.17 GiB`, sha256 `6b33a1aa...`); `reference/aegires-api/` (`e7b2ae2`); `agent-kit` starter (`2026-12-12T10:33:23Z`, `pack.sh=5baf3f33`, `run.sh=8519b890`).

## Locked Architecture & Invariants
- **`llm/` (UNTOUCHED):** Standalone OpenAI HTTP daemon on `127.0.0.1:18080`, pure Hexagon NPU 2-session split (`HTP0:0,HTP0:1`, `dark-roast-9b`), managed by `llm/install.py` + `llm/llmctl.py`.
- **`discord/` plumbing (UNTOUCHED):** Zero-dependency Node v26+ Gateway v10 (`zlib-stream`) + REST v10 (`api.mjs` already includes `fetchGuildEmojis` + `addReaction` matching `reference/aegires-api/`).
- **Dual-Backend Strategy (Phase 4 Target — zero cross-bottlenecking):**
  - **Local backend:** Preserves verified Phase 2 `dark-roast-9b` pipeline 100% intact (reply-chain-first memory, strict alternation, static KV prompt, zero emoji/reactions, NPU thermal gate, single-slot per-channel queue).
  - **Cloud backend:** Direct Google AI Studio native `v1beta/models/{model}:generateContent` client (zero deps, `x-goog-api-key`, `safetySettings=OFF`, explicit `thinkingConfig`, thought-part stripping, per-model cooldowns on `429`/`404`/`5xx`, fast fail on invalid key); separate multi-person transcript (`#N @handle`, reply links, reactions, capped self-echo), per-person channel queue slots, `isHeavy()` reply-chain router, `MeltdownGuard` (user/channel burst limits, repetition/loop blocker, length & mention caps), optional `EmojiGuard` (non-Nitro guild emojis ranked by use, max 1/reply w/ alternating cooldown, strict reaction cooldown), skips NPU thermal gate.
  - **Persona & Identity (Cloud):** Balanced regular (neither timid/preachy nor edgy/combative), concise runtime awareness of own `@handle`, multi-person group chat, and owner/operator `@vicezedo` without clogging the system prompt; gitignored multi-line prompt files (`discord/prompt.local.txt`, `discord/prompt.cloud.txt`, fallback to existing `discord/prompt.env`).
- **`stackctl.sh` (`bot`):** Side-by-side `bot start|restart [local|cloud]`, `bot stop|status|logs`, persistent `bot mode [local|cloud]` (gitignored `discord/mode.env`), named API key switcher `bot key <list|use|add|rm>` (gitignored `discord/keys.env`, auto-migrates existing `discord/gemini.env` key without echoing secrets), `termux-wake-lock` in cloud mode, plus `bot-mode` / `bot-key` aliases in `~/.bashrc`.

## File Map (compact)
- `stackctl.sh`: Unified local+cloud controller (`bot`) with `mode` and `key` subcommands.
- `llm/`: `manifest.json`, `install.py`, `llmctl.py`, `README.md`.
- `discord/`: `.env.example`, `README.md`, `bot.mjs`, `discordctl.mjs`, `verify.mjs`, `lib/*.mjs` (adding modular `local_backend.mjs`, `cloud_client.mjs`, `cloud_backend.mjs`, `cloud_guards.mjs`).
- `pack.sh`, `run.sh`, `HANDOFF.md`, `reference/aegires-api/`, `reports/`: Kit scripts, handoff guide, protocol ref, verified reports.

## Decision Log & Dead Ends (do not retry failed paths)
| Decision | Why (with evidence) | Dead Ends Ruled Out |
| --- | --- | --- |
| `dark-roast-9b` (`i1-IQ4_NL`) on `HTP0:0,HTP0:1` | Passed `verify.mjs` & live chat (`9.56s` boot, `6.5–7.0 t/s`, `batt 32.6–33.9°C`, `npu0 42–50°C`) | `HauhauCS/Qwen3.5-9B`, `Impish_Mind_8B`, 12B+, OpenCL/CPU |
| Clean rebuild from `main` with separate local & cloud backends | Claude's `gemini` branch mixed 15+ `if (cloud)` forks into `bot.mjs`, broke `verify.mjs`, left NPU thermal gate active, used `prompt.env` hack | Patching `gemini` branch directly; sharing one tangled prompt/queue path across 9B local & cloud |
| Native Google AI Studio `v1beta` `generateContent` API | Live probes proved `740–1231ms` casual (`MINIMAL`) & `3947ms` smart (`LOW`) with `safety=OFF` & zero thought leaks | `/v1beta/openai` wrapper (27–63s Flash stalls, no native safety/thinking control); `gemini-3.8-flash`/`3.7-flash` on `MINIMAL` (`HTTP 400`); `gemini-2.5-flash-lite` (`HTTP 404`); `gemma-4` as primary (`>15s` timeouts/`503`); `maxOutputTokens < 512` with thinking > `MINIMAL` |

## Verified Facts (checked on source/device — do not re-research)
- **Device (`reports/phase1-*.txt`):** SD 8 Gen 3, `14.8 GiB` RAM, `tz107` batt / `tz63` skin / `tz30` npu0, unsigned CDSP PD; `python3 3.14.10`, `node 26.13.1`, `git 2.56.1`.
- **9B NPU (`403b1f1`):** Passed 10m sustained gate on `HTP0:0,HTP0:1` & `verify.mjs`; `dark-roast-9b` boots in `9.56s`, `think_leaks=0`.
- **Native Google AI Studio Probes (2026-12-12, `v1beta` `generateContent`, `safety=OFF`):**
  - Fast casual ladder (`MINIMAL`, `maxOutputTokens=512`): `gemini-3.5-flash-lite` (`1022ms`), `gemini-3.1-flash-lite` (`1231ms`), `gemini-3.6-flash` (`740ms`), `gemini-3.5-flash` (`14.3s`).
  - Smart heavy ladder (`LOW`, `maxOutputTokens=1536`): `gemini-3.6-flash` (`3947ms`, `think=398`), fallback to `gemini-3.5-flash` (`MINIMAL`) -> fast lite ladder -> optional last-resort `gemma-4-31b-it` / `gemma-4-26b-a4b-it`.
- **Local runtime files present (gitignored, keep intact):** `discord/.env`, `discord/gemini.env` (has `LLM_API_KEY`), `discord/prompt.env` (`13` lines).

## Milestones & Open Items
- [x] Phase 0–3: Audited/rebuilt `discord/` local brain, upgraded to `dark-roast-9b`, added `stackctl.sh`, merged `dev` -> `main` (`403b1f1`, 2026-12-12)
- [x] Phase 4 Scoping: Audited `gemini` branch (`3fe4ce0`, `7ceed02`), verified Discord API & live native AI Studio model ladder (2026-12-12)
- [ ] Phase 4: Implement clean dual-backend local+cloud architecture, `bot mode`/`bot key`, persona/prompt hygiene, and extended `discord/verify.mjs` on `dev`
- [ ] Phase 5: Live E2E verification (both cloud & local modes), cleanup (`gemini` branch decision, docs/`HANDOFF.md`), merge `dev` -> `main`
- **Open items / Untested:** Phase 4 code not written yet.

## Log
- 2026-12-12: Completed Phases 0–3 (`403b1f1`), synced `agent-kit` starter (`b240e2d`).
- 2026-12-12: Audited Claude's `gemini` branch, probed native Google AI Studio `v1beta` models/thinking/safety live, locked Phase 4 dual-backend rebuild spec on `dev`.
