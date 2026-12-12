# Phase 0 — v2 Discord-Gemini Gateway Research & Go/No-Go (2026-12-12)

## 1. Upstream Open-Source Library Audit
- **SaseQ/discord-mcp** (Java, Spring Boot + JDA, MIT, active Oct 2026): Bot-only server-administration MCP toolset (channels, categories, webhooks, moderation) targeting Docker. Heavy JVM/Spring footprint; wrong fit for a lightweight conversational bridge.
- **aiko-chan-ai/discord.js-selfbot-v13** (JS, GPL-3.0, 15 deps): Archived Oct 2025. Unmaintained; disqualified.
- **dolfies/discord.py-self** (Python, MIT, active Dec 2026): Maintained user-account fork, but locks the project into Python and a selfbot-only ecosystem incompatible with standard `discord.py`.
- **discordjs/discord.js** & **discordeno/discordeno** (TS/Node, Apache-2.0, active Dec 2026): Strong official Bot libraries, no user-account support.
- **jakobdylanc/llmcord** (Python, MIT, active Dec 2026): Clean bot-only Discord LLM frontend with reply-chain history patterns, but text-only without structured reaction/silence actions.
- **googleapis/js-genai** (`@google/genai` v3.9.0, 4 deps): Official Node SDK; unnecessary since native Node 26 `fetch` hits `v1beta` `generateContent` directly with zero dependencies.

## 2. Live Gemini v1beta Probes (Active Key, 2026-12-12)
- **Structured Output (`responseMimeType: application/json` + `responseSchema`, `MINIMAL`):**
  - `gemini-3.5-flash-lite`: 3/3 valid JSON in `546–1022ms` (`114–150` input tokens). Correctly chose `reply` (targeted message ID + server emoji), `react` (funny moment), and `silent` (two-person side chat).
  - `gemini-3.6-flash`: `2112ms` valid JSON on react test; hit free-tier daily quota cap (`limit: 20` req/day, HTTP 429) and transient HTTP 503 high-demand spikes.
- **Native Function Calling (`mode: ANY`, `MINIMAL`):**
  - `gemini-3.5-flash-lite`: 3/3 valid calls in `609–623ms`, but cost `331–367` input tokens (~2.5x structured JSON overhead).
- **Official API Reference Notes (Dec 2026):**
  - `responseJsonSchema` is preferred over legacy `responseSchema` in `v1beta` `generateContent`.
  - `temperature` is no longer supported and is silently ignored on Gemini 3.6 Flash and newer models.
  - Inline vision supports PNG/JPEG/WebP up to 20 MB.

## 3. Locked v2 Go/No-Go Decisions
1. **Drop local LLM from the Discord bridge:** Removes dual-backend, thermal, tiny-context, and prompt-babysitting bottlenecks. Keep `local-llm-stack` (`main`) untouched as the finished Hexagon NPU `dark-roast-9b` archive.
2. **Spin off into a separate fresh private repo in Phase 1:** Publicizing a repo later exposes its full git history permanently; starting clean gives a public-ready commit history from commit #1 with zero local-LLM baggage.
3. **Discord Transport:** Zero-dependency Node.js client, user-account only for now (protocol-matched to `reference/aegires-api/`), cleanly isolated behind a transport interface so Official Bot mode can be swapped in later for public release.
4. **AI Brain & Routing:** Pure persona-only `systemInstruction`; single-turn structured JSON action (`reply` / `react` / `reply_and_react` / `silent`, `target_message_id`, deterministic server emoji validation); inline image vision; message debouncing + reply-chain context + all-chat throttling; quota-aware model & key router (`gemini-3.5-flash-lite` / `gemini-3.1-flash-lite` primary, `gemini-3.6-flash` reserved for heavy turns with daily-429 parking until reset, avoid `gemini-3.8-flash`).
