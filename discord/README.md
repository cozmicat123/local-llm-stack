# discord/ — Decoupled Discord User-Account Chat Integration

Zero-dependency Node.js (v26+) Discord Gateway v10 (zlib-stream) + REST v10 user-account bridge derived from `reference/aegires-api/`. Talks strictly to the standalone `llm/` component over HTTP (`LLM_BASE_URL`, default `http://127.0.0.1:18080`).

## Setup
1. Ensure the standalone LLM server is running:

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
