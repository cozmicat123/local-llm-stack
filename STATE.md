# STATE.md — local-llm-stack
Next: Phase 1 — Cleanly rebuild discord/ bot brain (discord/lib/config.mjs, discord/lib/context.mjs, discord/bot.mjs, discord/lib/llm_client.mjs, discord/.env.example, discord/README.md, discord/verify.mjs) per the locked Phase 0 spec while keeping llm/ and discord network plumbing untouched; preserve owner's DISCORD_TOKEN/DISCORD_CHANNELS in discord/.env, pass syntax + verify.mjs checks against live llm/, and commit on dev.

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
- **`llm/` (LOCKED — untouched):** Standalone OpenAI HTTP daemon on `127.0.0.1:18080` (`/health`, `/v1/models`, `/v1/chat/completions`), zero Discord coupling, pure Hexagon NPU `HTP0` (`libggml-htp-v75.so`, unsigned CDSP PD via `/vendor/lib64/libcdsprpc.so`), non-thinking flags (`-c 4096 --parallel 1 --reasoning off --reasoning-budget 0`, `temp=0.7`, `top_p=0.8`, `top_k=20`), optional gitignored `llm/local.json`, managed via `llm/install.py` + `llm/llmctl.py`.
- **`discord/` plumbing (LOCKED — untouched):** `discord/lib/{gateway,zlib_stream,api,super_properties,thermal}.mjs` and `discord/discordctl.mjs` (zero-dependency Node v26+, Gateway v10 zlib-stream + REST v10 protocol-verified against `reference/aegires-api/`).
- **`discord/` bot brain (LOCKED Phase 1 Rebuild Spec — owner Go approved):**
  - **Keep:** Decoupled `LLM_BASE_URL` HTTP boundary, `DISCORD_TRIGGER_MODE=mention_or_reply` (allowlisted DMs auto-reply unless `prefix`), `DISCORD_REPLY_REFERENCE=true`, `AEG1:` E2EE skip, CDN URL collapsing, thermal/cooldown/queue guardrails, and silent logging of AutoMod blocks (`200000`/`200001`), deleted-target (`10008`/`50035`), LLM errors, and thermal pauses to `discord.log` only (zero public chat error/block/refusal notices or reactions).
  - **Drop permanently:** Custom guild emoji scraping/injection/rewriting (`fetchGuildEmojis`, `selectRelevantEmojis`, `resolveOutgoingEmojis`), `<<react:...>>` reaction DSL & reaction-only replies, refusal-prefix tagging, and public failure reactions/messages.
  - **Rebuild cleanly (`config.mjs`, `context.mjs`, `bot.mjs`, `llm_client.mjs`, `.env.example`, `verify.mjs`):**
    1. **Reply-chain-first memory:** Track `replyToId` (live + seeded messages); pull direct reply-chain ancestors first (up to ~4–6 turns), then at most 3–4 very recent channel messages (short bg TTL ~90s) so busy-channel chatter never evicts the active exchange. Strict `user`/`assistant` alternation; no meta-instruction walls.
    2. **Static KV-cacheable system prompt:** Fixed per process (never mutated per turn with dynamic emoji/roster/reaction rules); short, natural regular-user persona (1–2 short casual sentences, neutral/direct/unbothered, neither friendly nor edgy/combative unless asked, no lecturing/refusing).
    3. **Reliable `@mentions`:** Show speakers with clean `@username` handles (avoiding multi-word display names in prompts that cause `@ the only way in` failures); remember participants from messages, mentions, replies, seeds, and `GUILD_MEMBER_LIST_UPDATE`; resolve outgoing `@name` / `@ name` (tolerant of accidental space after `@`, display/nick/username/compact aliases, Unicode-safe) to `<@id>`, neutralize `@everyone`/`@here`/`<@&role>`, and suppress redundant ping of the replied-to user.
    4. **`llm_client.mjs`:** Pass `chat_template_kwargs: { enable_thinking: false }` (matching `llm/llmctl.py:322`), keep `max_tokens` tight (`100`–`120`), and strip any stray `<think>` tags.

## File Map (compact)
- `llm/`: `manifest.json`, `install.py`, `llmctl.py`, `README.md` (locked standalone daemon).
- `discord/`: `.env.example`, `README.md`, `bot.mjs`, `discordctl.mjs`, `verify.mjs`, `lib/{config,super_properties,zlib_stream,api,gateway,llm_client,thermal,context}.mjs`.
- `reference/aegires-api/`, `reports/`: read-only protocol reference & prior verified probe/thermal reports.

## Decision Log & Dead Ends (do not retry failed paths)
| Decision | Why (with evidence) | Dead Ends Ruled Out |
| --- | --- | --- |
| Keep `Qwen3.5-4B` on pure Hexagon `HTP0` | Passed 10m gate (`12.66 t/s`, `1.62%` CPU, `batt 32.3->32.0°C`, `reports/phase3-qwen35-4b-sustained.txt`); live Discord `npu0 40–48°C` | Adreno 750 OpenCL GPU (`16.8 t/s`, 28s load, `51.6°C` skin on 1B), CPU (`80.5°C` cpu0 on 1B), 8B NPU (`Dolphin3-8B` `fastrpc_mmap` IOVA crash in `reports/phase3-cand2/cand3`) |
| Drop emojis, reactions, & public error notices | Dynamic prompt churn broke KV cache; `discord.log` showed 4 empty `reaction_only_sent` and hidden-default bloat hurting 4B coherence | Keeping dynamic guild-emoji prompt injection, `<<react:...>>` DSL, or `[blocked by server automod]`/`[llm error]` chat spam |
| Keep `discord/` network layer; rebuild bot brain | `gateway/zlib_stream/api/super_properties` match `reference/aegires-api/`; failures live in `bot.mjs` (831L) + `context.mjs` (549L) | Rewriting working Gateway/REST plumbing or stacking more regex patches onto bloated `bot.mjs`/`context.mjs` |

## Verified Facts (checked on source/device — do not re-research)
- **Hardware & OS (`reports/phase1-*.txt`):** SD 8 Gen 3, `14.8 GiB` RAM, `108/108` thermal zones (`tz107` batt, `tz63` skin, `tz30` npu0), unrooted Hexagon CDSP domain 3 Unsigned PD; `python3 3.14.10`, `node 26.13.1`, `git 2.56.1`, `gh 2.104.0`.
- **`llm/` baseline (`reports/phase3-qwen35-4b-sustained.txt`, `phase4-llm-verify.txt`):** `5.55s` cold start (`631 MiB` RSS), `0.00%` idle CPU, `12.66 t/s`, `think_leaks=0`; `proc.poll()` fix in `54639fd`.
- **Phase 0 root causes (`discord/lib/{config,context}.mjs`, `discord/bot.mjs`, `discord/.run/discord.log`):** Unset `.env` keys silently enabled guild emojis (110 loaded), reactions, and public notices; flat 8-msg window evicted bot's own turns in busy channel; dynamic system prompt broke KV cache; display-name mentions broke on `@ spaced name` and only showed roster on `mention|ping|tag`.

## Milestones & Open Items
- [x] Phase 0: Targeted `discord/` Audit, Symptom Interview & Drop/Refactor/Rebuild Verdict (2026-12-12)
- [ ] Phase 1: Clean `discord/` Rework (& Targeted `llm/` Fixes Only If Proven)
- [ ] Phase 2: Live End-to-End Verification & Failure-Mode Testing
- [ ] Phase 3: Hygiene Audit, `README.md` + `HANDOFF.md`, Merge `dev` -> `main`
- **Open items / Untested:** Implement and verify Phase 1 `discord/` rebuild against live `llm/` + mock Discord harness.

## Log
- 2026-12-12: Switched repo to latest `agent-kit` templates on `dev`; locked verified `llm/` baseline.
- 2026-12-12: Completed Phase 0 zero-truncation audit (`discord/`, `llm/`, `discord.log`, `reference/aegires-api/`, Phase 2–3 benchmarks); owner approved Go to keep `llm/` + `discord/` network layer untouched, drop emojis/reactions/public notices, and cleanly rebuild bot brain in Phase 1.
