# STATE.md — local-llm-stack
Next: Phase 2 — Live End-to-End Verification & Failure-Mode Testing on-device with the real Discord channel (long chats, busy-channel reply chains, rapid messages, @mentions, zero emoji/reaction spam, coherent non-meltdown replies, reconnects, thermal gating, and discord.log inspection).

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
- **`discord/` bot brain (Phase 1 REBUILT & VERIFIED):**
  - `config.mjs` (157L): Dropped all emoji/reaction/public-notice flags; kept clean `allowMentions`, `LLM_*`, reply-chain `CONTEXT_*`, rate-limit, and thermal guard settings.
  - `llm_client.mjs` (92L): Explicitly sends `chat_template_kwargs: { enable_thinking: false }`, tight `max_tokens` (`110` default), and strips paired/orphan `<think>` tags.
  - `context.mjs` (404L): Reply-chain-first memory (`maxChainTurns=6`, immediate reply parent preserved even past `ttlMs`, plus `<=4` recent non-chain msgs within 90s `bgTtlMs`), strict `user`/`assistant` alternation, zero meta-instruction walls, clean `@username` prompt handles, custom emoji markup stripped from incoming text, space-tolerant + Unicode/display/nick/username/compact outgoing `@mention` resolution, `@everyone`/`@here`/`<@&role>` neutralization, and redundant replied-user ping suppression.
  - `bot.mjs` (623L): Static per-process KV-cacheable system prompt (`_composeStaticSystemPrompt()` appends fixed handle/mention/no-prefix rules once at startup), zero guild emoji scraping or reactions, silent logging only for AutoMod (`200000`/`200001`), deleted targets (`10008`/`50035`), LLM errors, and thermal pauses, `AEG1:` E2EE skip, and bare `@bot` reply-summon support.

## File Map (compact)
- `llm/`: `manifest.json`, `install.py`, `llmctl.py`, `README.md` (locked standalone daemon).
- `discord/`: `.env.example`, `README.md`, `bot.mjs`, `discordctl.mjs`, `verify.mjs`, `lib/{config,super_properties,zlib_stream,api,gateway,llm_client,thermal,context}.mjs`.
- `reference/aegires-api/`, `reports/`: read-only protocol reference & prior verified probe/thermal reports.

## Decision Log & Dead Ends (do not retry failed paths)
| Decision | Why (with evidence) | Dead Ends Ruled Out |
| --- | --- | --- |
| Keep `Qwen3.5-4B` on pure Hexagon `HTP0` | Passed 10m gate (`12.66 t/s`, `1.62%` CPU, `batt 32.3->32.0°C`, `reports/phase3-qwen35-4b-sustained.txt`); live Discord `npu0 40–48°C` | Adreno 750 OpenCL GPU (`16.8 t/s`, 28s load, `51.6°C` skin on 1B), CPU (`80.5°C` cpu0 on 1B), 8B NPU (`Dolphin3-8B` `fastrpc_mmap` IOVA crash in `reports/phase3-cand2/cand3`) |
| Drop emojis, reactions, & public error notices | Dynamic prompt churn broke KV cache; `discord.log` showed 4 empty `reaction_only_sent` and hidden-default bloat hurting 4B coherence | Keeping dynamic guild-emoji prompt injection, `<<react:...>>` DSL, or `[blocked by server automod]`/`[llm error]` chat spam |
| Keep `discord/` network layer; rebuild bot brain | `gateway/zlib_stream/api/super_properties` match `reference/aegires-api/`; rebuilt brain cut 336 lines and passed live `verify.mjs` (`959ms` reply-chain recall through 8 noisy msgs) | Rewriting working Gateway/REST plumbing or stacking regex patches onto bloated `bot.mjs`/`context.mjs` |

## Verified Facts (checked on source/device — do not re-research)
- **Hardware & OS (`reports/phase1-*.txt`):** SD 8 Gen 3, `14.8 GiB` RAM, `108/108` thermal zones (`tz107` batt, `tz63` skin, `tz30` npu0), unrooted Hexagon CDSP domain 3 Unsigned PD; `python3 3.14.10`, `node 26.13.1`, `git 2.56.1`, `gh 2.104.0`.
- **`llm/` baseline (`reports/phase3-qwen35-4b-sustained.txt`, `phase4-llm-verify.txt`):** `5.55s` cold start (`631 MiB` RSS), `0.00%` idle CPU, `12.66 t/s`, `think_leaks=0`; `proc.poll()` fix in `54639fd`.
- **Phase 1 verification (2026-12-12, live `qwen3.5-4b` + mock Discord):** `node discord/verify.mjs` PASS (`enable_thinking=false`, static system prompt, reply-chain recall through 8 noisy msgs in `959ms`, zero emoji scraping/reactions, silent AutoMod `200000` & deleted target `50035`, OP 6 RESUME, fatal 4004, `batt=30.6°C`, `skin=32.5°C`, `npu0=41.4°C`).

## Milestones & Open Items
- [x] Phase 0: Targeted `discord/` Audit, Symptom Interview & Drop/Refactor/Rebuild Verdict (2026-12-12)
- [x] Phase 1: Clean `discord/` Rework — Rebuilt Bot Brain & Verified Against Live `llm/` (2026-12-12)
- [ ] Phase 2: Live End-to-End Verification & Failure-Mode Testing
- [ ] Phase 3: Hygiene Audit, `README.md` + `HANDOFF.md`, Merge `dev` -> `main`
- **Open items / Untested:** Start `discord/discordctl.mjs` against real Discord channel in Phase 2, test live failure modes, and inspect `discord/.run/discord.log` (also check if `discord/.env` has any stale `LLM_SYSTEM_PROMPT` wording worth refreshing).

## Log
- 2026-12-12: Switched repo to latest `agent-kit` templates on `dev`; locked verified `llm/` baseline.
- 2026-12-12: Completed Phase 0 zero-truncation audit (`discord/`, `llm/`, `discord.log`, `reference/aegires-api/`, Phase 2–3 benchmarks); owner approved Go to rebuild `discord/` bot brain.
- 2026-12-12: Completed Phase 1 `discord/` bot brain rebuild (`config.mjs`, `llm_client.mjs`, `context.mjs`, `bot.mjs`, `verify.mjs`, `.env.example`, `README.md`); verified against live `llm/` (`verify.mjs` PASS) and pushed on `dev`.
