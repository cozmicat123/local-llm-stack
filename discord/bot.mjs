#!/usr/bin/env node
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig, maskToken } from "./lib/config.mjs";
import { DiscordApiClient } from "./lib/api.mjs";
import { DiscordGatewayClient } from "./lib/gateway.mjs";
import { LocalLlmClient } from "./lib/llm_client.mjs";
import { checkThermalGate } from "./lib/thermal.mjs";
import {
  ChannelContextStore,
  normalizeDiscordText,
  resolveAuthorName,
} from "./lib/context.mjs";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function createLogger(levelName = "info") {
  const min = LEVELS[levelName] ?? LEVELS.info;
  const emit = (lvl, msg, extra) => {
    if ((LEVELS[lvl] ?? 20) < min) return;
    const ts = new Date().toISOString();
    const tail = extra !== undefined ? ` ${JSON.stringify(extra)}` : "";
    process.stdout.write(`[${ts}] [${lvl.toUpperCase()}] ${msg}${tail}\n`);
  };
  return {
    debug: (m, e) => emit("debug", m, e),
    info: (m, e) => emit("info", m, e),
    warn: (m, e) => emit("warn", m, e),
    error: (m, e) => emit("error", m, e),
  };
}

// Mirrors Aegires Crypto.looksEncrypted prefix check so we never feed E2EE ciphertext to the LLM.
function looksEncrypted(text) {
  if (!text) return false;
  return text.startsWith("AEG1:") || text.startsWith("aeg1:");
}

export class DiscordLlmBridge {
  constructor(cfg) {
    this.cfg = cfg;
    this.log = createLogger(cfg.logLevel);
    this.api = new DiscordApiClient(cfg.token, { baseUrl: cfg.discordApiBase });
    this.llm = new LocalLlmClient(cfg.llm);
    this.context = new ChannelContextStore(cfg.context);
    this.gateway = null;

    this.selfUserId = cfg.tokenUserId;
    this.channelGuildMap = new Map();
    this.lastChannelReplyAt = new Map();
    this.lastUserReplyAt = new Map();
    this.thermalPausedUntil = 0;

    this.queue = [];
    this.busy = false;
    this.stopping = false;
  }

  async check() {
    const llmHealth = await this.llm.health();
    const thermal = checkThermalGate(this.cfg.thermal);
    const summary = {
      token_set: Boolean(this.cfg.token),
      token_masked: maskToken(this.cfg.token),
      token_user_id: this.cfg.tokenUserId,
      channels: this.cfg.channels,
      trigger_mode: this.cfg.triggerMode,
      dry_run: this.cfg.dryRun,
      llm_base_url: this.cfg.llm.baseUrl,
      llm_health: llmHealth,
      thermal,
    };
    this.log.info("check", summary);
    return summary;
  }

  async start() {
    if (!this.cfg.token) throw new Error("DISCORD_TOKEN is required");
    if (this.cfg.channels.length === 0) {
      throw new Error("DISCORD_CHANNELS must contain at least one numeric channel ID");
    }

    const llmHealth = await this.llm.health();
    if (!llmHealth.ok) {
      throw new Error(`Local LLM unhealthy at ${this.cfg.llm.baseUrl}: HTTP ${llmHealth.status}`);
    }
    this.log.info("llm_ready", { baseUrl: this.cfg.llm.baseUrl, model: this.cfg.llm.model });

    const me = await this.api.fetchCurrentUser();
    if (me?.id) this.selfUserId = me.id;
    this.log.info("discord_auth_ok", {
      selfUserId: this.selfUserId,
      username: me?.username || null,
      channels: this.cfg.channels.length,
      triggerMode: this.cfg.triggerMode,
      dryRun: this.cfg.dryRun,
    });

    for (const chId of this.cfg.channels) {
      try {
        const meta = await this.api.fetchChannel(chId);
        const guildId = meta?.guild_id || null;
        this.channelGuildMap.set(chId, guildId);
        this.log.info("channel_resolved", {
          channelId: chId,
          guildId,
          type: meta?.type ?? null,
          name: meta?.name ?? null,
        });
        if (this.cfg.context.seedLimit > 0) {
          await this._seedChannel(chId);
        }
      } catch (err) {
        this.log.warn("channel_resolve_failed", { channelId: chId, error: err.message });
      }
    }

    this.gateway = new DiscordGatewayClient(this.cfg.token, {
      url: this.cfg.discordGatewayUrl,
      logger: this.log,
    });

    for (const chId of this.cfg.channels) {
      this.gateway.subscribeChannel(this.channelGuildMap.get(chId) || null, chId);
    }

    this.gateway.on("ready", ({ type, data }) => {
      if (data?.user?.id) this.selfUserId = data.user.id;
      this.log.info("gateway_ready", { type, selfUserId: this.selfUserId });
    });

    this.gateway.on("warn", (msg) => this.log.warn("gateway_warn", { msg }));

    this.gateway.on("disconnected", ({ reason, fatal }) => {
      this.log.warn("gateway_disconnected", { reason, fatal });
      if (fatal) {
        this.log.error("gateway_fatal_exit", { reason });
        this.stop();
        process.exitCode = 2;
      }
    });

    this.gateway.on("dispatch", ({ type, data }) => {
      if (!data) return;
      if (type === "MESSAGE_CREATE") this._onMessageCreate(data);
      else if (type === "MESSAGE_UPDATE") this._onMessageUpdate(data);
      else if (type === "MESSAGE_DELETE") this._onMessageDelete(data);
    });

    this.gateway.connect();
  }

  async _seedChannel(channelId) {
    try {
      const msgs = await this.api.fetchMessages(channelId, this.cfg.context.seedLimit);
      if (!Array.isArray(msgs)) return;
      for (const m of msgs.reverse()) {
        if (!m?.content || looksEncrypted(m.content)) continue;
        const text = normalizeDiscordText(m.content, m, this.selfUserId);
        if (!text) continue;
        const isSelf = m.author?.id === this.selfUserId;
        this.context.record(channelId, {
          id: m.id,
          role: isSelf ? "assistant" : "user",
          author: isSelf ? null : resolveAuthorName(m),
          text,
        });
      }
      this.log.debug("channel_seeded", { channelId, count: msgs.length });
    } catch (err) {
      this.log.warn("channel_seed_failed", { channelId, error: err.message });
    }
  }

  _onMessageUpdate(d) {
    const chId = d.channel_id;
    if (!chId || !this.cfg.channelSet.has(chId) || !d.content) return;
    if (looksEncrypted(d.content)) return;
    const text = normalizeDiscordText(d.content, d, this.selfUserId);
    if (!text) return;
    const isSelf = d.author?.id === this.selfUserId;
    this.context.record(chId, {
      id: d.id,
      role: isSelf ? "assistant" : "user",
      author: isSelf ? null : resolveAuthorName(d),
      text,
    });
  }

  _onMessageDelete(d) {
    const chId = d.channel_id;
    if (!chId || !this.cfg.channelSet.has(chId) || !d.id) return;
    this.context.delete(chId, d.id);
  }

  _shouldRespond(msg) {
    const raw = String(msg.content || "").trim();
    const isDm = !msg.guild_id;
    const mode = this.cfg.triggerMode;

    if (mode === "prefix") {
      return raw.startsWith(this.cfg.prefix);
    }
    if (isDm || mode === "all") return true;

    const mentioned =
      Array.isArray(msg.mentions) && msg.mentions.some((u) => u?.id === this.selfUserId);
    const repliedToSelf = msg?.referenced_message?.author?.id === this.selfUserId;
    return mentioned || repliedToSelf;
  }

  _onMessageCreate(msg) {
    const chId = msg.channel_id;
    if (!chId || !this.cfg.channelSet.has(chId)) return;

    const authorId = msg?.author?.id;
    if (!authorId) return;

    const raw = String(msg.content || "").trim();
    if (!raw || looksEncrypted(raw)) return;

    if (authorId === this.selfUserId) {
      const selfText = normalizeDiscordText(raw, msg, this.selfUserId);
      if (selfText) this.context.record(chId, { id: msg.id, role: "assistant", text: selfText });
      return;
    }

    if (!this.cfg.allowBots && (msg.author?.bot || msg.webhook_id)) return;

    let cleanText = normalizeDiscordText(raw, msg, this.selfUserId);
    if (this.cfg.triggerMode === "prefix" && cleanText.startsWith(this.cfg.prefix)) {
      cleanText = cleanText.slice(this.cfg.prefix.length).trim();
    }
    if (!cleanText) return;

    const authorName = resolveAuthorName(msg);
    let contextText = cleanText;
    if (msg.referenced_message?.content && !looksEncrypted(msg.referenced_message.content)) {
      const refSnippet = String(msg.referenced_message.content).replace(/\s+/g, " ").slice(0, 120);
      contextText = `[replying to "${refSnippet}"] ${cleanText}`;
    }

    this.context.record(chId, {
      id: msg.id,
      role: "user",
      author: authorName,
      text: contextText,
    });

    if (!this._shouldRespond(msg)) return;

    const now = Date.now();
    const lastCh = this.lastChannelReplyAt.get(chId) || 0;
    if (now - lastCh < this.cfg.rate.channelCooldownMs) {
      this.log.debug("cooldown_channel_skip", { chId, waitMs: this.cfg.rate.channelCooldownMs - (now - lastCh) });
      return;
    }
    const lastU = this.lastUserReplyAt.get(authorId) || 0;
    if (now - lastU < this.cfg.rate.userCooldownMs) {
      this.log.debug("cooldown_user_skip", { authorId, waitMs: this.cfg.rate.userCooldownMs - (now - lastU) });
      return;
    }

    if (this.queue.length >= this.cfg.rate.maxQueueDepth) {
      this.log.warn("queue_full_drop", { chId, msgId: msg.id, depth: this.queue.length });
      return;
    }

    this.queue.push({
      channelId: chId,
      guildId: msg.guild_id || this.channelGuildMap.get(chId) || null,
      messageId: msg.id,
      authorId,
      authorName,
      enqueuedAt: now,
    });
    this._processQueue();
  }

  async _processQueue() {
    if (this.busy || this.stopping) return;
    this.busy = true;

    try {
      while (this.queue.length > 0 && !this.stopping) {
        const job = this.queue.shift();

        if (Date.now() < this.thermalPausedUntil) {
          this.log.warn("thermal_cooldown_skip", {
            channelId: job.channelId,
            remainingMs: this.thermalPausedUntil - Date.now(),
          });
          continue;
        }

        const gate = checkThermalGate(this.cfg.thermal);
        if (!gate.ok) {
          this.thermalPausedUntil = Date.now() + this.cfg.thermal.cooldownMs;
          this.log.warn("thermal_gate_tripped", {
            reason: gate.reason,
            pauseMs: this.cfg.thermal.cooldownMs,
          });
          continue;
        }

        const messages = this.context.buildPromptMessages(
          job.channelId,
          this.cfg.llm.systemPrompt
        );

        if (this.cfg.typing && !this.cfg.dryRun) {
          this.api.triggerTyping(job.channelId).catch(() => {});
        }

        let result;
        try {
          result = await this.llm.chat(messages);
        } catch (err) {
          this.log.error("llm_error", { channelId: job.channelId, error: err.message });
          continue;
        }

        if (!result.content) {
          this.log.warn("llm_empty_reply", { channelId: job.channelId });
          continue;
        }

        this.lastChannelReplyAt.set(job.channelId, Date.now());
        this.lastUserReplyAt.set(job.authorId, Date.now());

        if (this.cfg.dryRun) {
          this.log.info("dry_run_reply", {
            channelId: job.channelId,
            replyTo: job.messageId,
            elapsedMs: result.elapsedMs,
            completionTokens: result.completionTokens,
            content: result.content,
          });
          this.context.record(job.channelId, {
            id: `dry-${Date.now()}`,
            role: "assistant",
            text: result.content,
          });
          continue;
        }

        try {
          const sent = await this.api.sendMessage(job.channelId, result.content, {
            replyToMessageId: this.cfg.replyReference ? job.messageId : null,
            replyToGuildId: this.cfg.replyReference ? job.guildId : null,
          });
          const firstId = sent?.[0]?.id || null;
          this.context.record(job.channelId, {
            id: firstId,
            role: "assistant",
            text: result.content,
          });
          this.log.info("reply_sent", {
            channelId: job.channelId,
            sentId: firstId,
            chunks: sent.length,
            elapsedMs: result.elapsedMs,
            promptTokens: result.promptTokens,
            completionTokens: result.completionTokens,
            temps: gate.temps,
          });
        } catch (err) {
          this.log.error("discord_send_error", { channelId: job.channelId, error: err.message });
        }
      }
    } finally {
      this.busy = false;
    }
  }

  stop() {
    this.stopping = true;
    this.queue = [];
    if (this.gateway) {
      this.gateway.shutdown();
      this.gateway = null;
    }
    this.log.info("stopped");
  }
}

async function main() {
  const args = process.argv.slice(2);
  const cfg = loadConfig();
  const bridge = new DiscordLlmBridge(cfg);

  if (args.includes("--check")) {
    const res = await bridge.check();
    process.exit(res.llm_health.ok ? 0 : 1);
  }

  const onSignal = (sig) => {
    bridge.log.info("signal_received", { sig });
    bridge.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));

  await bridge.start();
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    process.stderr.write(`FATAL: ${err.message}\n`);
    process.exit(1);
  });
}
