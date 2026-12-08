#!/usr/bin/env node
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig, maskToken } from "./lib/config.mjs";
import { DiscordApiClient, HttpError } from "./lib/api.mjs";
import { DiscordGatewayClient } from "./lib/gateway.mjs";
import { LocalLlmClient } from "./lib/llm_client.mjs";
import { checkThermalGate } from "./lib/thermal.mjs";
import {
  ChannelContextStore,
  detectRefusal,
  extractCustomEmojiNames,
  normalizeDiscordText,
  parseModelActions,
  resolveAuthorName,
  resolveOutgoingEmojis,
  resolveOutgoingMentions,
  selectRelevantEmojis,
  stripEchoedSpeakerPrefix,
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

function userExplicitlyAskedReaction(text) {
  return /\b(?:react|add\s+a?\s*reaction)\b/i.test(String(text || ""));
}

function userExplicitlyAskedMention(text) {
  return /\b(?:mention|ping|tag)\b/i.test(String(text || ""));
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
    this.selfDisplayName = null;
    this.selfUsername = null;
    this.selfNames = [];
    this.hasNitro = false;
    this.channelGuildMap = new Map();
    this.guildEmojis = new Map();
    this.seenMessageIds = new Set();
    this.sentMessageIds = new Set();
    this.ignoredNoticeIds = new Set();
    this.lastChannelReplyAt = new Map();
    this.lastUserReplyAt = new Map();
    this.lastReactionAt = new Map();
    this.thermalPausedUntil = 0;

    this.queue = [];
    this.busy = false;
    this.stopping = false;
  }

  _isSystemNoticeText(text) {
    const clean = String(text || "").trim();
    if (!clean) return false;
    const notices = [this.cfg.notify.blockMessage, this.cfg.notify.errorMessage]
      .filter(Boolean)
      .map((s) => s.trim());
    if (notices.some((n) => clean === n || clean.startsWith(`${n} (`))) return true;
    const refPrefix = this.cfg.notify.refusalPrefix?.trim();
    if (refPrefix && clean.startsWith(refPrefix)) return true;
    return false;
  }

  _rememberIgnoredNoticeId(id) {
    if (!id) return;
    this.ignoredNoticeIds.add(id);
    if (this.ignoredNoticeIds.size > 200) {
      const oldest = this.ignoredNoticeIds.values().next().value;
      if (oldest) this.ignoredNoticeIds.delete(oldest);
    }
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
      features: this.cfg.features,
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
    this.selfDisplayName = me?.global_name || me?.username || null;
    this.selfUsername = me?.username || null;
    this.selfNames = [me?.global_name, me?.username].filter(Boolean);
    this.hasNitro = Number(me?.premium_type || 0) > 0;
    this.log.info("discord_auth_ok", {
      selfUserId: this.selfUserId,
      username: me?.username || null,
      hasNitro: this.hasNitro,
      channels: this.cfg.channels.length,
      triggerMode: this.cfg.triggerMode,
      dryRun: this.cfg.dryRun,
    });

    const fetchedGuilds = new Set();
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
        if (
          guildId &&
          !fetchedGuilds.has(guildId) &&
          (this.cfg.features.allowCustomEmojis || this.cfg.features.allowReactions)
        ) {
          fetchedGuilds.add(guildId);
          await this._loadGuildEmojis(guildId);
        }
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
      else if (type === "GUILD_MEMBER_LIST_UPDATE") this._onMemberListUpdate(data);
    });

    this.gateway.connect();
  }

  async _loadGuildEmojis(guildId) {
    try {
      const list = await this.api.fetchGuildEmojis(guildId);
      if (!Array.isArray(list)) return;
      const map = new Map();
      for (const e of list) {
        if (!e?.id || !e?.name || e.available === false) continue;
        const animated = Boolean(e.animated);
        if (animated && !this.hasNitro) continue;
        map.set(e.name.toLowerCase(), { id: String(e.id), name: String(e.name), animated });
      }
      this.guildEmojis.set(guildId, map);
      this.log.info("guild_emojis_loaded", { guildId, usable: map.size, total: list.length });
    } catch (err) {
      this.log.warn("guild_emojis_failed", { guildId, error: err.message });
    }
  }

  async _seedChannel(channelId) {
    try {
      const msgs = await this.api.fetchMessages(channelId, this.cfg.context.seedLimit);
      if (!Array.isArray(msgs)) return;
      for (const m of msgs.reverse()) {
        this.context.rememberMessageUsers(channelId, m, this.selfUserId);
        if (!m?.content || looksEncrypted(m.content)) continue;
        const isSelf = m.author?.id === this.selfUserId;
        if (isSelf && this._isSystemNoticeText(m.content)) continue;
        this.context.rememberEmojis(channelId, extractCustomEmojiNames(m.content));
        const text = normalizeDiscordText(m.content, m, this.selfUserId, {
          participants: this.context.getParticipants(channelId),
          maxChars: this.cfg.context.maxMsgChars,
        });
        if (!text) continue;
        const parsedTs = m.timestamp ? Date.parse(m.timestamp) : NaN;
        if (isSelf && m.id) this._rememberSentId(m.id);
        this.context.record(channelId, {
          id: m.id,
          role: isSelf ? "assistant" : "user",
          author: isSelf ? null : resolveAuthorName(m),
          text,
          ts: Number.isFinite(parsedTs) ? parsedTs : Date.now(),
        });
      }
      this.log.debug("channel_seeded", { channelId, count: msgs.length });
    } catch (err) {
      this.log.warn("channel_seed_failed", { channelId, error: err.message });
    }
  }

  _buildSystemPrompt(job) {
    const parts = [this.cfg.llm.systemPrompt.trim()];
    const rules = [
      "Reply ONLY to the latest message; only use recent chat if it directly relates to it. Never copy sender names or prefixes into your reply.",
    ];
    if (this.selfDisplayName || this.selfUsername) {
      const idLabel =
        this.selfDisplayName && this.selfUsername && this.selfDisplayName !== this.selfUsername
          ? `${this.selfDisplayName} (username: ${this.selfUsername})`
          : this.selfDisplayName || this.selfUsername;
      rules.push(`Your Discord name is ${idLabel}.`);
    }

    if (this.cfg.features.allowMentions) {
      rules.push("To ping another user, write @ExactName (never ping the person you are replying to).");
      if (job.askedMention) {
        const roster = this.context.getMentionableUsers(job.channelId, {
          excludeIds: [this.selfUserId, job.authorId],
          limit: 8,
        });
        if (roster.length > 0) {
          rules.push(
            `Users in this channel you can @mention (pick from these exact names, never invent one): ${roster.map((n) => `@${n}`).join(", ")}.`
          );
        }
      }
    }

    const emojiMap = job.guildId ? this.guildEmojis.get(job.guildId) : null;
    if (this.cfg.features.allowCustomEmojis && emojiMap && this.cfg.features.maxPromptEmojis > 0) {
      const relevant = selectRelevantEmojis({
        emojiMap,
        recentEmojiNames: this.context.getRecentEmojis(job.channelId),
        triggerText: job.triggerText,
        favoriteEmojis: this.cfg.features.favoriteEmojis,
        maxCount: this.cfg.features.maxPromptEmojis,
      });
      if (relevant.length > 0) {
        const list = relevant.map((e) => `:${e.name}:`).join(" ");
        rules.push(`Optional server emojis (only if relevant): ${list}`);
      }
    }

    if (this.cfg.features.allowReactions && job.askedReaction) {
      rules.push(
        "The user asked for a Discord reaction. Add <<react:EMOJI>> at the end of your reply (example: done <<react:💀>>)."
      );
    }

    parts.push(rules.join(" "));
    return parts.join("\n");
  }

  async _safeReact(channelId, messageId, emoji) {
    if (!emoji || !channelId || !messageId || this.cfg.dryRun) return false;
    try {
      await this.api.addReaction(channelId, messageId, emoji);
      return true;
    } catch (err) {
      if (err instanceof HttpError && err.isUnknownMessage) {
        this.log.debug("discord_react_deleted_msg", { channelId, messageId, emoji });
        return false;
      }
      this.log.warn("discord_react_error", { channelId, messageId, emoji, error: err.message });
      return false;
    }
  }

  async _notifyFailure(job, { reaction, message, logEvent, details }) {
    this.log.warn(logEvent, { channelId: job.channelId, messageId: job.messageId, ...details });
    if (this.cfg.dryRun) return;
    if (reaction) {
      await this._safeReact(job.channelId, job.messageId, reaction);
    }
    if (message) {
      try {
        const sent = await this.api.sendMessage(job.channelId, message, {
          replyToMessageId: this.cfg.replyReference ? job.messageId : null,
          replyToGuildId: this.cfg.replyReference ? job.guildId : null,
          allowedMentions: { parse: [], replied_user: false },
        });
        for (const s of sent || []) {
          if (s?.id) this._rememberIgnoredNoticeId(s.id);
        }
      } catch (err) {
        if (err instanceof HttpError && err.isUnknownMessage) {
          this.log.debug("notify_deleted_msg_skip", { channelId: job.channelId, messageId: job.messageId });
          return;
        }
        this.log.warn("notify_send_error", { channelId: job.channelId, error: err.message });
      }
    }
  }

  _onMessageUpdate(d) {
    const chId = d.channel_id;
    if (!chId || !this.cfg.channelSet.has(chId) || !d.content) return;
    if (d.id && this.ignoredNoticeIds.has(d.id)) return;
    this.context.rememberMessageUsers(chId, d, this.selfUserId);
    if (looksEncrypted(d.content)) return;
    const isSelf = d.author?.id === this.selfUserId;
    if (isSelf && this._isSystemNoticeText(d.content)) return;
    const text = normalizeDiscordText(d.content, d, this.selfUserId, {
      participants: this.context.getParticipants(chId),
      maxChars: this.cfg.context.maxMsgChars,
    });
    if (!text) return;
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
    const before = this.queue.length;
    this.queue = this.queue.filter((j) => !(j.channelId === chId && j.messageId === d.id));
    if (this.queue.length !== before) {
      this.log.debug("queued_job_dropped_deleted", { channelId: chId, messageId: d.id });
    }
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
    const refId = msg?.message_reference?.message_id || msg?.referenced_message?.id || null;
    const repliedToSelf =
      msg?.referenced_message?.author?.id === this.selfUserId ||
      Boolean(refId && this.sentMessageIds.has(refId));
    return mentioned || repliedToSelf;
  }

  _rememberSentId(id) {
    if (!id) return;
    this.sentMessageIds.add(id);
    if (this.sentMessageIds.size > 300) {
      const oldest = this.sentMessageIds.values().next().value;
      if (oldest) this.sentMessageIds.delete(oldest);
    }
  }

  _onMemberListUpdate(d) {
    const guildId = d?.guild_id;
    if (!guildId || !Array.isArray(d.ops)) return;
    const targetChannels = [];
    for (const [chId, gId] of this.channelGuildMap.entries()) {
      if (gId === guildId) targetChannels.push(chId);
    }
    if (targetChannels.length === 0) return;

    const handleMember = (m) => {
      if (!m?.user?.id || m.user.bot) return;
      for (const chId of targetChannels) {
        this.context.rememberUser(chId, m.user, m, this.selfUserId);
      }
    };
    for (const op of d.ops) {
      if (Array.isArray(op?.items)) {
        for (const item of op.items) {
          if (item?.member) handleMember(item.member);
        }
      }
      if (op?.item?.member) handleMember(op.item.member);
    }
  }

  _rememberSeenId(id) {
    if (!id) return false;
    if (this.seenMessageIds.has(id)) return true;
    this.seenMessageIds.add(id);
    if (this.seenMessageIds.size > 500) {
      const oldest = this.seenMessageIds.values().next().value;
      if (oldest) this.seenMessageIds.delete(oldest);
    }
    return false;
  }

  _onMessageCreate(msg) {
    const chId = msg.channel_id;
    if (!chId || !this.cfg.channelSet.has(chId)) return;
    if (msg.id && this._rememberSeenId(msg.id)) return;

    const authorId = msg?.author?.id;
    if (!authorId) return;

    this.context.rememberMessageUsers(chId, msg, this.selfUserId);

    const raw = String(msg.content || "").trim();
    if (!raw || looksEncrypted(raw)) return;

    if (authorId === this.selfUserId) {
      if (msg.member?.nick && !this.selfNames.includes(msg.member.nick)) {
        this.selfNames.push(msg.member.nick);
      }
      if ((msg.id && this.ignoredNoticeIds.has(msg.id)) || this._isSystemNoticeText(raw)) {
        return;
      }
      const selfText = normalizeDiscordText(raw, msg, this.selfUserId, {
        participants: this.context.getParticipants(chId),
        maxChars: this.cfg.context.maxMsgChars,
      });
      if (selfText) this.context.record(chId, { id: msg.id, role: "assistant", text: selfText });
      return;
    }

    if (!this.cfg.allowBots && (msg.author?.bot || msg.webhook_id)) return;

    this.context.rememberEmojis(chId, extractCustomEmojiNames(raw));

    let cleanText = normalizeDiscordText(raw, msg, this.selfUserId, {
      participants: this.context.getParticipants(chId),
      maxChars: this.cfg.context.maxMsgChars,
    });
    if (this.cfg.triggerMode === "prefix" && cleanText.startsWith(this.cfg.prefix)) {
      cleanText = cleanText.slice(this.cfg.prefix.length).trim();
    }
    if (!cleanText) return;

    const authorName = resolveAuthorName(msg);
    let contextText = cleanText;
    const refMsg = msg.referenced_message;
    // Only inline a quoted snippet when replying to a third party (our own replies are already in assistant history)
    if (
      refMsg?.content &&
      refMsg.author?.id !== this.selfUserId &&
      !looksEncrypted(refMsg.content)
    ) {
      const refAuthor = resolveAuthorName(refMsg);
      const refSnippet = String(refMsg.content).replace(/\s+/g, " ").slice(0, 100);
      contextText = `(replying to ${refAuthor}: "${refSnippet}") ${cleanText}`;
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
      this.log.debug("cooldown_channel_skip", {
        chId,
        waitMs: this.cfg.rate.channelCooldownMs - (now - lastCh),
      });
      return;
    }
    const lastU = this.lastUserReplyAt.get(authorId) || 0;
    if (now - lastU < this.cfg.rate.userCooldownMs) {
      this.log.debug("cooldown_user_skip", {
        authorId,
        waitMs: this.cfg.rate.userCooldownMs - (now - lastU),
      });
      return;
    }

    const job = {
      channelId: chId,
      guildId: msg.guild_id || this.channelGuildMap.get(chId) || null,
      messageId: msg.id,
      authorId,
      authorName,
      triggerText: cleanText,
      askedReaction: userExplicitlyAskedReaction(cleanText),
      askedMention: userExplicitlyAskedMention(cleanText),
      enqueuedAt: now,
    };

    // Coalesce pending jobs per channel so bursts never pile up stale replies
    const existingIdx = this.queue.findIndex((j) => j.channelId === chId);
    if (existingIdx >= 0) {
      this.queue[existingIdx] = job;
    } else if (this.queue.length >= this.cfg.rate.maxQueueDepth) {
      this.log.warn("queue_full_drop", { chId, msgId: msg.id, depth: this.queue.length });
      return;
    } else {
      this.queue.push(job);
    }

    this.lastChannelReplyAt.set(chId, now);
    this.lastUserReplyAt.set(authorId, now);
    this._processQueue();
  }

  async _processQueue() {
    if (this.busy || this.stopping) return;
    this.busy = true;

    try {
      while (this.queue.length > 0 && !this.stopping) {
        const job = this.queue.shift();

        if (Date.now() - job.enqueuedAt > this.cfg.rate.maxJobAgeMs) {
          this.log.warn("stale_job_drop", {
            channelId: job.channelId,
            messageId: job.messageId,
            ageMs: Date.now() - job.enqueuedAt,
          });
          continue;
        }

        if (Date.now() < this.thermalPausedUntil) {
          await this._notifyFailure(job, {
            reaction: this.cfg.notify.onThermal ? this.cfg.notify.thermalReaction : null,
            message: null,
            logEvent: "thermal_cooldown_skip",
            details: { remainingMs: this.thermalPausedUntil - Date.now() },
          });
          continue;
        }

        const gate = checkThermalGate(this.cfg.thermal);
        if (!gate.ok) {
          this.thermalPausedUntil = Date.now() + this.cfg.thermal.cooldownMs;
          await this._notifyFailure(job, {
            reaction: this.cfg.notify.onThermal ? this.cfg.notify.thermalReaction : null,
            message: null,
            logEvent: "thermal_gate_tripped",
            details: { reason: gate.reason, pauseMs: this.cfg.thermal.cooldownMs },
          });
          continue;
        }

        const systemPrompt = this._buildSystemPrompt(job);
        const messages = this.context.buildPromptMessages(job.channelId, systemPrompt, {
          targetMessageId: job.messageId,
        });
        if (messages.length < 2) {
          this.log.warn("prompt_empty_skip", { channelId: job.channelId, messageId: job.messageId });
          continue;
        }

        if (this.cfg.typing && !this.cfg.dryRun) {
          this.api.triggerTyping(job.channelId).catch(() => {});
        }

        let result;
        try {
          result = await this.llm.chat(messages);
        } catch (err) {
          await this._notifyFailure(job, {
            reaction: this.cfg.notify.onError ? this.cfg.notify.errorReaction : null,
            message: this.cfg.notify.onError ? this.cfg.notify.errorMessage : null,
            logEvent: "llm_error",
            details: { error: err.message },
          });
          continue;
        }

        const emojiMap = job.guildId ? this.guildEmojis.get(job.guildId) : null;
        const allowReactNow = this.cfg.features.allowReactions && job.askedReaction;

        const parsed = parseModelActions(result.content, emojiMap, {
          allowReactions: allowReactNow,
          maxReactions: this.cfg.features.maxReactionsPerMsg,
        });

        let finalText = stripEchoedSpeakerPrefix(parsed.text, {
          authorNames: [job.authorName, ...this.context.getUserAliases(job.channelId, job.authorId)],
          selfNames: this.selfNames,
        });
        const reactions = parsed.reactions;

        if (!finalText && reactions.length === 0) {
          await this._notifyFailure(job, {
            reaction: this.cfg.notify.onError ? this.cfg.notify.errorReaction : null,
            message: this.cfg.notify.onError ? this.cfg.notify.errorMessage : null,
            logEvent: "llm_empty_reply",
            details: { elapsedMs: result.elapsedMs },
          });
          continue;
        }

        const refusal = detectRefusal(finalText);
        if (refusal.refused) {
          this.log.warn("llm_refusal_detected", {
            channelId: job.channelId,
            messageId: job.messageId,
            pattern: refusal.pattern,
            preview: finalText.slice(0, 120),
          });
          if (this.cfg.notify.onRefusal) {
            if (this.cfg.notify.refusalReaction && !reactions.includes(this.cfg.notify.refusalReaction)) {
              reactions.unshift(this.cfg.notify.refusalReaction);
            }
            if (this.cfg.notify.refusalPrefix && !finalText.startsWith(this.cfg.notify.refusalPrefix)) {
              finalText = `${this.cfg.notify.refusalPrefix}${finalText}`;
            }
          }
        }

        if (finalText) {
          if (this.cfg.features.allowMentions) {
            finalText = resolveOutgoingMentions(finalText, this.context.getParticipants(job.channelId), {
              skipUserId: this.cfg.replyReference ? job.authorId : null,
            });
          }
          if (this.cfg.features.allowCustomEmojis && emojiMap) {
            finalText = resolveOutgoingEmojis(finalText, emojiMap, {
              maxCustomEmojis: this.cfg.features.maxOutputEmojis,
            });
          }
        }

        this.lastChannelReplyAt.set(job.channelId, Date.now());
        this.lastUserReplyAt.set(job.authorId, Date.now());

        if (this.cfg.dryRun) {
          this.log.info("dry_run_reply", {
            channelId: job.channelId,
            replyTo: job.messageId,
            elapsedMs: result.elapsedMs,
            completionTokens: result.completionTokens,
            reactions,
            refused: refusal.refused,
            content: finalText,
          });
          if (finalText && !refusal.refused) {
            this.context.record(job.channelId, {
              id: `dry-${Date.now()}`,
              role: "assistant",
              text: finalText,
            });
          }
          continue;
        }

        let reactedCount = 0;
        for (const rEmoji of reactions) {
          if (await this._safeReact(job.channelId, job.messageId, rEmoji)) {
            reactedCount++;
            this.lastReactionAt.set(job.channelId, Date.now());
          }
        }

        if (!finalText) {
          this.log.info("reaction_only_sent", {
            channelId: job.channelId,
            messageId: job.messageId,
            reactions,
            reactedCount,
            elapsedMs: result.elapsedMs,
            temps: gate.temps,
          });
          continue;
        }

        try {
          const sent = await this.api.sendMessage(job.channelId, finalText, {
            replyToMessageId: this.cfg.replyReference ? job.messageId : null,
            replyToGuildId: this.cfg.replyReference ? job.guildId : null,
          });
          const firstId = sent?.[0]?.id || null;
          for (const s of sent || []) {
            if (s?.id) this._rememberSentId(s.id);
          }
          if (refusal.refused) {
            // Never record refusals in context so future turns don't mimic refusal phrasing
            for (const s of sent || []) {
              if (s?.id) this._rememberIgnoredNoticeId(s.id);
            }
          } else {
            this.context.record(job.channelId, {
              id: firstId,
              role: "assistant",
              text:
                normalizeDiscordText(finalText, null, this.selfUserId, {
                  participants: this.context.getParticipants(job.channelId),
                  maxChars: this.cfg.context.maxMsgChars,
                }) || finalText,
            });
          }
          this.log.info("reply_sent", {
            channelId: job.channelId,
            sentId: firstId,
            chunks: sent.length,
            reactions: reactedCount,
            refused: refusal.refused,
            elapsedMs: result.elapsedMs,
            promptTokens: result.promptTokens,
            completionTokens: result.completionTokens,
            temps: gate.temps,
          });
        } catch (err) {
          if (err instanceof HttpError && err.isUnknownMessage) {
            this.log.warn("discord_target_deleted", {
              channelId: job.channelId,
              messageId: job.messageId,
            });
            continue;
          }
          const isAutoMod = err instanceof HttpError && err.isAutoModBlock;
          const isBlocked = isAutoMod || (err instanceof HttpError && (err.status === 400 || err.status === 403));
          const notice = isAutoMod
            ? this.cfg.notify.blockMessage
            : isBlocked
              ? `${this.cfg.notify.blockMessage} (HTTP ${err.status})`
              : this.cfg.notify.errorMessage;
          await this._notifyFailure(job, {
            reaction: this.cfg.notify.onBlock ? this.cfg.notify.blockReaction : null,
            message: this.cfg.notify.onBlock ? notice : null,
            logEvent: isAutoMod ? "discord_automod_blocked" : "discord_send_error",
            details: {
              status: err instanceof HttpError ? err.status : null,
              discordCode: err instanceof HttpError ? err.discordCode : null,
              error: err.message,
            },
          });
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
