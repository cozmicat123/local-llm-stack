# STATE.md — local-llm-stack
Active Phase: Phase 0 — v2 Discord-LLM Gateway Research & Go/No-Go
Next: Research proven open-source Discord/LLM projects & libraries (including `SaseQ/discord-mcp`, user-account protocol constraints vs existing libraries, and official Google AI Studio `v1beta` structured outputs / tool calling / context caching), run live read-only probes on the active key, and present a clean, plain-English v2 architecture for owner Go/No-Go before writing any code.
Stop When: Research findings and live Gemini API probe results are verified and recorded, owner gives explicit plain-English Go/No-Go on the v2 architecture, `STATE.md` is advanced to Phase 1 (v2 implementation), committed/pushed on `dev`, and `./pack.sh` is run.

## Setup, Targets & Pins
- **Repo:** `~/local-llm-stack` (working `dev`, v1 baseline `main` at `b240e2d`; old prototypes at `dev` `df2c35b` and `gemini` `7ceed02` for reference only) = `https://github.com/cozmicat123/local-llm-stack` (private)
- **Pack output:** `/sdcard/Download/pack-local-llm-stack.txt` (generated via `./pack.sh`)
- **Dev machine:** OnePlus 12 (`CPH2573`), YAAP Vanilla Android 17 (no GApps), unrooted Termux-only (no PC).
- **Project target:** Personal — this OnePlus 12 (`SM8650`, Adreno 750, Hexagon CDSP HTP v75).
- **Upstream / Reference Pins:** `llama.cpp` `b13043`; `dark-roast-9b` (`i1-IQ4_NL`, `5.17 GiB`, sha256 `6b33a1aa...`); `reference/aegires-api/` (`e7b2ae2`); `agent-kit` starter (`2026-12-12T10:33:23Z`, `pack.sh=5baf3f33`, `run.sh=8519b890`).

## v2 Pivot Goal & Non-Negotiables
- **Product Goal:** Build a clean, senior-dev-grade, zero-overhead Discord-LLM chatbot gateway (NOT an autonomous agent) where code cooperates with frontier Gemini models instead of duct-taping text output onto Discord.
- **Core Capabilities to Research & Design Properly:**
  - Clean user-account Discord transport (audit whether any proven library supports user-account protocol safely or if keeping/hardening the zero-dep Aegires-matched transport is cleaner).
  - Structured Discord interaction primitives (native Gemini structured outputs or lightweight tool/action schemas for replying to specific messages, reacting, using valid server/Unicode emojis, or choosing to stay silent) — zero regex `REACT:` roulette.
  - Unpolluted system prompt: user's prompt file defines persona ONLY; never inject hidden "customer service" / length / tone babysitting rules or `"not an AI"` fallbacks.
  - Proper multi-user chat history & reply-chain awareness, smart **all-chat** participation with throttling/cooldowns/silence decisions, and seamless quota-aware model fallback (switching to cheaper/next model cleanly on 429/limits).
- **`llm/` (UNTOUCHED, on the side):** Standalone Hexagon NPU daemon (`dark-roast-9b`) remains intact; v2 focuses on getting the Discord-LLM architecture right first without 4B/9B local-model compromises.

## File Map (compact)
- `stackctl.sh`: Unified controller (`bot`) with `mode` and `key` subcommands.
- `llm/`: `manifest.json`, `install.py`, `llmctl.py`, `README.md` (untouched).
- `discord/`: Current v1/Phase 4 implementation (reference/baseline to be replaced or cleanly redesigned after Phase 0 Go/No-Go).
- `pack.sh`, `run.sh`, `HANDOFF.md`, `reference/aegires-api/`, `reports/`: Kit scripts, handoff guide, protocol ref, verified reports.

## Decision Log & Dead Ends (do not retry failed paths)
| Decision / Lesson | Why (with evidence) | Dead Ends Ruled Out |
| --- | --- | --- |
| Pivot to research-first v2 Discord-LLM architecture | Phase 4 (`df2c35b`) carried over 4B local-model duct tape: hardcoded HR/formatting rules appended in `composeCloudSystemPrompt`, `"not an AI"` default fallback, local mode ignoring `prompt.env`, and regex `REACT:` parsing | Prompt-babysitting frontier Gemini models; regex roulette for reactions/emojis; stacking patches onto v1 wrapper code |
| Native Google AI Studio `v1beta` `generateContent` API | Live probes proved `740–1231ms` casual (`MINIMAL`) & `3947ms` smart (`LOW`) with `safety=OFF` & zero thought leaks | `/v1beta/openai` wrapper (27–63s stalls); `gemini-3.8-flash`/`3.7-flash` on `MINIMAL` (`HTTP 400`); `gemini-2.5-flash-lite` (`HTTP 404`); `gemma-4` as primary; `maxOutputTokens < 512` with thinking > `MINIMAL` |
| `dark-roast-9b` (`i1-IQ4_NL`) on `HTP0:0,HTP0:1` | Verified v1 local baseline (`403b1f1`: `9.56s` boot, `6.5–7.0 t/s`, `batt 32.6–33.9°C`, `npu0 42–50°C`) | `HauhauCS/Qwen3.5-9B`, `Impish_Mind_8B`, 12B+, OpenCL/CPU |

## Verified Facts (checked on source/device — do not re-research)
- **Device (`reports/phase1-*.txt`):** SD 8 Gen 3, `14.8 GiB` RAM, `tz107` batt / `tz63` skin / `tz30` npu0, unsigned CDSP PD; `python3 3.14.10`, `node 26.13.1`, `git 2.56.1`.
- **Native Google AI Studio Probes (2026-12-12, `v1beta` `generateContent`, `safety=OFF`):**
  - Fast casual (`MINIMAL`, `maxOutputTokens=512`): `gemini-3.5-flash-lite` (`1022ms`), `gemini-3.1-flash-lite` (`1231ms`), `gemini-3.6-flash` (`740ms`), `gemini-3.5-flash` (`14.3s`).
  - Smart heavy (`LOW`, `maxOutputTokens=1536`): `gemini-3.6-flash` (`3947ms`, `think=398`), fallback to `gemini-3.5-flash` (`MINIMAL`) -> lite ladder.
- **Local runtime files present (gitignored, keep intact — user edited prompt):** `discord/.env`, `discord/keys.env` (`chmod 600`, `default` key), `discord/gemini.env`, `discord/prompt.env`.

## Milestones & Open Items
- [x] v1 Baseline (`main` `b240e2d`): Working local Hexagon NPU `dark-roast-9b` daemon + zero-dep Discord user-account bridge + `stackctl.sh` (`bot`).
- [x] Phase 4 prototype (`dev` `df2c35b`): Dual-backend + native `v1beta` client + `bot mode`/`bot key`; audited and pivoted away from v1 wrapper design (2026-12-12).
- [ ] Phase 0 (v2): Research open-source references (`SaseQ/discord-mcp`, Discord libraries, Gemini structured outputs/tools/caching) + live probes -> plain-English Go/No-Go.
- [ ] Phase 1+ (v2): Clean architecture rebuild, verification, live E2E, docs, merge to `main`.
- **Open items / Untested:** `SaseQ/discord-mcp` code audit; live Gemini `v1beta` `responseSchema` / `functionDeclarations` latency & reliability probes on active key; all-chat silence/throttling design.

## Log
- 2026-12-12: Completed v1 Phases 0–3 (`403b1f1`), synced `agent-kit` (`b240e2d`), built Phase 4 prototype (`df2c35b`).
- 2026-12-12: Pivoted to research-first v2 Discord-LLM gateway architecture; reset `STATE.md` to Phase 0 (Research & Go/No-Go).
