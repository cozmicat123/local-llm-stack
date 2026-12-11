# discord/ — Decoupled Discord User-Account Chat Bridge

Zero-dependency Node.js (v26+) Discord Gateway v10 (zlib-stream) + REST v10 user-account bridge derived from `reference/aegires-api/`. Talks strictly to the standalone `llm/` daemon over HTTP (`LLM_BASE_URL`, default `http://127.0.0.1:18080`).

## Design Highlights
- **Static KV-cacheable system prompt:** Built once per process (no per-turn emoji/roster mutations) with `chat_template_kwargs: { enable_thinking: false }`.
- **Reply-chain-first memory:** Tracks `replyToId` across live and seeded messages so direct reply threads (up to 6 turns) stay intact even in busy channels, paired with at most 3-4 short-TTL (90s) recent channel messages and strict `user`/`assistant` alternation.
- **Clean `@mentions`:** Prompts use space-free `@username` handles; outgoing `@name` / `@ name` (display, nick, username, compact, Unicode) resolve to `<@id>`, neutralize `@everyone`/`@here`/`<@&role>`, and suppress redundant pings of the replied-to user.
- **Silent error handling:** AutoMod blocks (`200000`/`200001`), deleted targets (`10008`/`50035`), LLM errors, and thermal pauses log to `discord/.run/discord.log` only—zero public chat error notices, refusal tags, or reactions.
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
