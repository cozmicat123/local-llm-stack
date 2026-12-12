# STATE.md — local-llm-stack
Active Phase: Phase 1 — Bootstrap & Build Standalone v2 Discord-Gemini Gateway Repo
Next: Confirm new repo name (and `gh` auth), create a fresh private standalone repo (bootstrapped with `agent-kit`, `reference/aegires-api/`, and clean v2 gitignored runtime config), and implement + verify the zero-dependency Node.js Discord-Gemini gateway cleanly from commit #1 while leaving `local-llm-stack` intact as the finished v1 Hexagon NPU archive.
Stop When: Standalone private repo is created and bootstrapped, core v2 Discord-Gemini gateway (isolated user-account transport, structured JSON actions, inline vision, debounced multi-user/reply-chain context, quota-aware model/key router, CLI control) passes offline + live E2E verification on-device, committed/pushed, and packed.

## Setup, Targets & Pins
- **Current Archive Repo:** `~/local-llm-stack` (working `dev`, finished v1 baseline `main` at `b240e2d`; old prototypes `df2c35b` / `7ceed02` kept for reference only) = `https://github.com/cozmicat123/local-llm-stack` (private)
- **Pack output:** `/sdcard/Download/pack-local-llm-stack.txt` (generated via `./pack.sh`)
- **Dev machine:** OnePlus 12 (`CPH2573`), YAAP Vanilla Android 17 (no GApps), unrooted Termux-only (no PC).
- **Project target:** Personal — OnePlus 12 (`SM8650`, SD 8 Gen 3), designed clean enough to publish standalone later.
- **Upstream / Reference Pins:** `llama.cpp` `b13043`; `dark-roast-9b` (`i1-IQ4_NL`, `5.17 GiB`, sha256 `6b33a1aa...`); `reference/aegires-api/` (`e7b2ae2`); `agent-kit` starter (`2026-12-12T10:33:23Z`, `pack.sh=5baf3f33`, `run.sh=8519b890`).

## Locked v2 Architecture (Owner Go — 2026-12-12)
- **Repo Strategy:** Keep `local-llm-stack` untouched (`llm/` + v1 bridge preserved on `main`); build v2 in a **separate fresh private repo** so future public release has a spotless commit history with zero local-LLM baggage.
- **Gemini-Only (No Local LLM):** Drops dual-backend/thermal/small-model duct tape; pure native Google AI Studio `v1beta` `generateContent` via built-in Node `fetch`.
- **Discord Transport:** Zero-dependency Node.js client, **user-account only for now** (Aegires-matched), isolated behind a clean transport boundary so Official Bot mode can be added cleanly before public release.
- **Structured Actions & Pure Persona:** User's prompt defines persona ONLY (zero hidden HR/length rules, zero `"not an AI"` fallbacks). Single-turn JSON structured output (`decision: reply|react|reply_and_react|silent`, `target_message_id`, `reply_text`, `emoji`) with deterministic server emoji validation and inline image vision (PNG/JPEG/WebP).
- **All-Chat & Quota Routing:** Short human debounce merging rapid messages, multi-user + reply-chain history, cheap local cooldown/channel gates + model `silent`/`react` judgment; `gemini-3.5-flash-lite`/`gemini-3.1-flash-lite` primary, `gemini-3.6-flash` saved for heavy turns with daily-429 parking until reset + multi-key rotation.

## File Map (compact)
- `stackctl.sh`, `llm/`, `discord/`: Finished v1 Hexagon NPU stack (`main`) + Phase 4 reference (`dev`).
- `reports/phase0-v2-research.md`: Verified Phase 0 library audit, live Gemini probes, and locked Go/No-Go decisions.
- `pack.sh`, `run.sh`, `HANDOFF.md`, `reference/aegires-api/`: Kit scripts, handoff guide, Discord protocol ref.

## Decision Log & Dead Ends (do not retry failed paths)
| Decision / Lesson | Why (with evidence) | Dead Ends Ruled Out |
| --- | --- | --- |
| Separate fresh repo, Gemini-only v2 | Publicizing a repo exposes full git history permanently; dropping local LLM eliminates dual-backend/thermal/prompt-babysitting bottlenecks | Deleting `llm/` inside `local-llm-stack` for later publicizing; dual local+cloud bridge; prompt-babysitting frontier models |
| Zero-dep Node transport (user-only now, bot-swappable later) | `discord.js-selfbot-v13` archived (Oct 2025); `SaseQ/discord-mcp` is heavy Java/Spring bot-only; `discord.py-self` locks into Python; `discord.js`/`discordeno` lack user mode | Third-party selfbot npm libs; Java MCP server; Python rewrite |
| Structured JSON output over function calling | Live probe (`gemini-3.5-flash-lite`, `MINIMAL`): 3/3 valid JSON in `546–1022ms` (`114–150` in-tok) vs `331–367` in-tok for tool calling | Regex `REACT:` parsing; function calling for single-turn chat actions; `/v1beta/openai` wrapper |
| Quota-aware model ladder & API quirks | Live probe hit `gemini-3.6-flash` free-tier `20/day` 429 & 503 spikes; official docs: prefer `responseJsonSchema`, `temperature` ignored on 3.6 Flash+ | Using `gemini-3.6-flash` for casual traffic; `gemini-3.8-flash` structured-output slowdown; relying on `temperature` on 3.6+ |

## Verified Facts (checked on source/device — do not re-research)
- **Device:** SD 8 Gen 3, `14.8 GiB` RAM, `python3 3.14.10`, `node 26.13.1`, `git 2.56.1`.
- **Live Gemini `v1beta` Probes (`2026-12-12`, `safety=OFF`):** `gemini-3.5-flash-lite` (`MINIMAL` structured JSON) `546–1022ms` (3/3 accurate `reply`/`react`/`silent`); `gemini-3.6-flash` `20/day` free-tier cap.
- **Local gitignored runtime files (keep intact to migrate in Phase 1):** `discord/.env`, `discord/keys.env` (`chmod 600`, `default` key), `discord/gemini.env`, `discord/prompt.env`.

## Milestones & Open Items
- [x] v1 Baseline (`main` `b240e2d`): Working local Hexagon NPU `dark-roast-9b` daemon + v1 Discord bridge + `stackctl.sh`.
- [x] Phase 0 (v2): Upstream audits + live Gemini `v1beta` probes + owner Go on separate standalone Gemini-only v2 repo (`reports/phase0-v2-research.md`).
- [ ] Phase 1 (v2): Create & bootstrap standalone private repo, verify `responseJsonSchema` & inline vision, build & verify v2 Discord-Gemini gateway end-to-end.

## Log
- 2026-12-12: Completed v1 Phases 0–3 (`403b1f1`), synced `agent-kit` (`b240e2d`), built Phase 4 prototype (`df2c35b`).
- 2026-12-12: Completed Phase 0 research + live probes; locked owner Go to build Gemini-only v2 Discord gateway in a fresh standalone repo (`reports/phase0-v2-research.md`).
