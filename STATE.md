# STATE.md — local-llm-stack
Next: Complete (Phase 3 merged `dev` -> `main`). Use `bot start|stop|restart|status|logs` for daily on-demand operation.

## Setup, Targets & Pins
- **Repo:** `~/local-llm-stack` (branch `dev`, default `main`) = `https://github.com/cozmicat123/local-llm-stack` (private)
- **Pack output:** `/sdcard/Download/pack-local-llm-stack.txt` (generated via `./pack.sh`)
- **Rolling log output:** `/sdcard/Download/out-local-llm-stack.txt`
- **Dev machine:** OnePlus 12 (`CPH2573`), YAAP Vanilla Android 17 (SDK 37, no GApps), unrooted Termux-only, daily KProfiles: Battery.
- **Project target:** Personal — this exact OnePlus 12 (`SM8650`, Adreno 750, Hexagon CDSP HTP v75).
- **Verified Pins:**
  - `ggml-org/llama.cpp` `b13043` (`6606b17dd`, `llama-b13043-bin-android-arm64-snapdragon.tar.gz`)
  - `mradermacher/Qwen3.5-9B-The-Defiant-Fable-DARK-ROAST-Uncensored-Heretic-NEO-IMATRIX-MAX-MTP-i1-GGUF` (`i1-IQ4_NL`, `5.17 GiB`, alias `dark-roast-9b`, sha256 `6b33a1aa558a213ea38f2ab2e804dc2b5e2ebd3e28c336cb474507d4a7f01280`)
  - `reference/aegires-api/` (`Curione23/Aegires` @ `e7b2ae230d00cd0f54df38084f28312d2f12c940`)

## Locked Architecture & Invariants
- **`llm/` (Standalone OpenAI HTTP Daemon):** `127.0.0.1:18080` (`/health`, `/v1/models`, `/v1/chat/completions`), zero Discord coupling, pure Hexagon NPU 2-session layer split (`HTP0:0,HTP0:1`, `-sm layer`, `-ngl 99`, `-lm none`, `--no-host`, `-fa on`), non-thinking flags (`-c 4096 --parallel 1 --reasoning off --reasoning-budget 0`, `temp=0.7`, `top_p=0.85`, `top_k=20`, `min_p=0.05`, `repeat_penalty=1.0`, `presence_penalty=0.5`), optional gitignored `llm/local.json`, managed via `llm/install.py` + `llm/llmctl.py` (`status` queries live `/v1/models` alias).
- **`discord/` plumbing (LOCKED):** `discord/lib/{gateway,zlib_stream,api,super_properties,thermal}.mjs` and `discord/discordctl.mjs` (zero-dependency Node v26+, Gateway v10 zlib-stream + REST v10 protocol-verified against `reference/aegires-api/`).
- **`discord/` bot brain (Phase 1 + Phase 2 Hardened & Verified):**
  - `config.mjs`: Clean `allowMentions`, `LLM_*` (`dark-roast-9b`, `min_p`, optional gitignored `LLM_FEW_SHOT_FILE`), tightened reply-chain `CONTEXT_*`, rate-limit, and thermal guard settings.
  - `llm_client.mjs`: Sends `chat_template_kwargs: { enable_thinking: false }`, `min_p`, `repeat_penalty`, `presence_penalty`, optional KV-cached `fewShot` turns, and strips paired/orphan `<think>` tags.
  - `context.mjs`: Strictly isolated explicit reply chains (`maxChainTurns=4`, never bridging across non-reply gaps into older topics), chronological timestamp insertion in `record()`, standalone-only recent context (`maxRecentMessages=2`, `bgTtlMs=45000`), strict `user`/`assistant` alternation, clean `@username` prompt handles, space/Unicode outgoing `@mention` resolution, and redundant replied-user ping suppression.
  - `bot.mjs`: Static per-process KV-cacheable system prompt (minimal baseline, no literal `@username` placeholder), fixed `_shouldRespond()` (triggers on replies asking to ping another user while ignoring messages opening with another user's ping), multi-user busy-queue handoff, cooldown rollback on LLM errors, sent-ID echo deduplication, silent AutoMod/deleted-target/error logging, and `AEG1:` E2EE skip.

## File Map (compact)
- `llm/`: `manifest.json`, `install.py`, `llmctl.py`, `README.md`.
- `discord/`: `.env.example`, `README.md`, `bot.mjs`, `discordctl.mjs`, `verify.mjs`, `lib/{config,super_properties,zlib_stream,api,gateway,llm_client,thermal,context}.mjs`.
- `reference/aegires-api/`, `reports/`: read-only protocol reference & verified probe/thermal reports.

## Decision Log & Dead Ends (do not retry failed paths)
| Decision | Why (with evidence) | Dead Ends Ruled Out |
| --- | --- | --- |
| Upgrade to `Defiant-Fable-DARK-ROAST` `9B` (`i1-IQ4_NL`, `5.17 GiB`) on `HTP0:0,HTP0:1` | Passed `verify.mjs` & live `#wastelands` testing (`9.56s` boot, `6.5–7.0 t/s`, `4.45 GiB` available RAM, `batt 33.7–33.9°C`, `npu0 42–50°C`) with natural texting tone and strong thread tracking | `HauhauCS/Qwen3.5-9B` (abliterated only—kept polite cloud-AI cadence), `Impish_Mind_8B` (too weak on multi-turn identity/pings), 12B+ models (exceed daily Android RAM ceiling), Adreno OpenCL/CPU backends (thermal spike) |
| Minimal prompt-only baseline (`LLM_FEW_SHOT_FILE=""` by default) | A/B testing on `DARK-ROAST` confirmed minimal prompt avoids over-the-top hostility and identity drift while keeping natural banter; optional `fewShot` loader retained for local opt-in | Aggressive multi-turn few-shot examples with real channel handles (caused persona hostility and speaker confusion) |
| Isolate explicit reply chains & insert context chronologically | Prevented older unrelated threads from bleeding across reply boundaries and fixed out-of-order referenced-message timestamps truncating recent chat | Implicit same-author stitching across explicit reply chains or injecting background chatter into active reply threads |

## Verified Facts (checked on source/device — do not re-research)
- **Hardware & OS (`reports/phase1-*.txt`):** SD 8 Gen 3, `14.8 GiB` RAM, `108/108` thermal zones (`tz107` batt, `tz63` skin, `tz30` npu0), unrooted Hexagon CDSP domain 3 Unsigned PD; `python3 3.14.10`, `node 26.13.1`, `git 2.56.1`, `gh 2.104.0`.
- **`llm/` 9B Hexagon baseline:** `Qwen3.5-9B` architecture passed 10m sustained gate on `HTP0:0,HTP0:1` (`reports/phase2-qwen35-9b-sustained-10m.txt`); `dark-roast-9b` (`i1-IQ4_NL`) boots in `9.56s` (`673 MiB` RSS), `6.5–7.0 t/s`, `think_leaks=0`.
- **Phase 2 verification (2026-12-12, live `dark-roast-9b` + mock & real Discord):** `node discord/verify.mjs` PASS (`batt=33.8°C`, `skin=35.3°C`, `npu0=46.5°C`), live `#wastelands` bridge running cleanly (`READY`, `batt=33.7°C`, `npu0=44.6°C`).

## Milestones & Open Items
- [x] Phase 0: Targeted `discord/` Audit, Symptom Interview & Drop/Refactor/Rebuild Verdict (2026-12-12)
- [x] Phase 1: Clean `discord/` Rework — Rebuilt Bot Brain & Verified Against Live `llm/` (2026-12-12)
- [x] Phase 2: Model Upgrade (`dark-roast-9b` on `HTP0:0,HTP0:1`), Live End-to-End Verification & Code Hardening (2026-12-12)
- [x] Phase 3: Hygiene Audit, `stackctl.sh` + `bot` Aliases, `README.md` + `HANDOFF.md`, Cleanup & Merge `dev` -> `main` (2026-12-12)
- **Open items:** None.

## Log
- 2026-12-12: Switched repo to latest `agent-kit` templates on `dev`; locked verified `llm/` baseline.
- 2026-12-12: Completed Phase 0 audit and Phase 1 `discord/` bot brain rebuild (`verify.mjs` PASS).
- 2026-12-12: Completed Phase 2 — upgraded to `Defiant-Fable-DARK-ROAST` `9B` (`i1-IQ4_NL`) on `HTP0:0,HTP0:1`, fixed reply-chain memory bleed, chronological context insertion, ping routing, multi-user busy cooldowns, and `llmctl.py` live alias/sampling sync (`verify.mjs` PASS + live `#wastelands` bridge verified).
- 2026-12-12: Completed Phase 3 — added `stackctl.sh` + `$PREFIX/bin/bot` + shell aliases, pruned unused GGUFs (`~12.3 GiB`) and scratch reports, synced READMEs + `HANDOFF.md`, committed on `dev`, and merged `dev` -> `main`.
