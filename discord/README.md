# discord/ — Decoupled Discord User-Account Chat Bridge

Zero-dependency Node.js (`v26+`) Discord Gateway v10 (`zlib-stream`) + REST v10 user-account bridge derived from `reference/aegires-api/`. Talks strictly to the standalone `llm/` daemon over HTTP (`LLM_BASE_URL`, default `http://127.0.0.1:18080`).

## Design Highlights
- **Static KV-cacheable system prompt:** Built once per process (no per-turn emoji/roster mutations) with `chat_template_kwargs: { enable_thinking: false }`, `min_p`, `repeat_penalty`, `presence_penalty`, and optional gitignored `LLM_FEW_SHOT_FILE` support (disabled by default).
- **Isolated reply-chain memory:** Tracks `replyToId` across live and seeded messages with chronological timestamp insertion so explicit reply threads (up to 4 turns) never bleed across unrelated topics; standalone mentions include at most 2 recent messages within `45s` (`CONTEXT_BG_TTL_MS=45000`).
- **Clean `@mentions` & routing:** Prompts use space-free `@username` handles; `_shouldRespond()` triggers on replies to the bot (even when the reply asks to ping another user) while ignoring messages opening with another user's ping; outgoing `@name` / `@ name` resolve to `<@id>`, neutralize `@everyone`/`@here`/`<@&role>`, and suppress redundant pings of the replied-to user.
- **Resilient queueing & silent error handling:** Different users arriving mid-generation can queue without hitting the active speaker's channel cooldown, LLM errors roll back cooldown stamps, sent IDs deduplicate gateway echoes, and AutoMod (`200000`/`200001`), deleted targets (`10008`/`50035`), LLM errors, and thermal pauses log to `discord/.run/discord.log` only.
- **E2EE safety:** Messages prefixed with `AEG1:` are ignored and never sent to the LLM.

## Setup
1. Start the standalone LLM server:

    python3 llm/llmctl.py start

2. Create your gitignored `discord/.env` from the template:

    cp discord/.env.example discord/.env
    chmod 600 discord/.env

3. Set `DISCORD_TOKEN` (raw user token) and `DISCORD_CHANNELS` (comma-separated channel IDs).

## Commands
- `node discord/discordctl.mjs start` — Start background daemon (logs to `discord/.run/discord.log`)
- `node discord/discordctl.mjs status` — Show daemon PID, config summary, LLM health, and thermal readings
- `node discord/discordctl.mjs logs [N]` — Print last N log lines
- `node discord/discordctl.mjs restart` — Restart daemon
- `node discord/discordctl.mjs stop` — Stop daemon cleanly
- `node discord/bot.mjs --check` — Verify config, LLM `/health`, and thermal sensors without connecting to Discord
- `node discord/verify.mjs` — Run unit tests plus live `llm/` + mock Discord integration verification
