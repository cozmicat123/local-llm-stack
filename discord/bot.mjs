#!/usr/bin/env node
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig, maskToken } from "./lib/config.mjs";
import { DiscordApiClient, HttpError } from "./lib/api.mjs";
import { DiscordGatewayClient } from "./lib/gateway.mjs";
import { LocalBackend } from "./lib/local_backend.mjs";
import { CloudBackend } from "./lib/cloud_backend.mjs";
import {
  ChannelContextStore,
  normalizeDiscordText,
  resolveAuthorHandle,
} from "./lib/context.mjs";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function createLogger(levelName = "info") {
  const min = LEVELS[levelName] ?? LEVELS.info;
  const emit = (lvl, msg, extra) => {
    if ((LEVELS[lvl] ?? 20) < min) return;
    const ts = new Date().toISOString();
    const tail = extra !== undefined ? " " + JSON.stringify(extra) : "";
    process.stdout.write("[" + ts + "] [" + lvl.toUpperCase() + "] " + msg + tail + "\n");
  };
  return {
    debug: (m, e) => emit("debug", m, e),
    info: (m, e) => emit("info", m, e),
    warn: (m, e) => emit("warn", m, e),
    error: (m, e) => emit("error", m, e),
  };
}

// Mirrors Aegires Crypto.looksEncrypted prefix check so E2EE ciphertext never enters LLM context.
function looksEncrypted(text) {
  if (!text) return false;
  return text.startsWith("AEG1:") || text.startsWith("aeg1:");
}

function getReplyToId(msg) {
  return msg?.message_reference?.message_id || msg?.referenced_message?.id || null;
}

export function createBackend(cfg) {
  return cfg.backend === "cloud" ? new CloudBackend(cfg) : new LocalBackend(cfg);
}

export class DiscordLlmBridge {
  constructor(cfg) {
    this.cfg = cfg;
    this.log = createLogger(cfg.logLevel);
    this.api = new DiscordApiClient(cfg.token, { baseUrl: cfg.discordApiBase });
    this.backend = createBackend(cfg);
    this.context = new ChannelContextStore(cfg.context);
    this.gateway = null;

    this.selfUserId = cfg.tokenUserId;
    this.selfUsername = null;
    this.selfNames = [];

    this.channelGuildMap = new Map();
    this.seenMessageIds = new Set();
    this.sentMessageIds = new Set();
    this.lastChannelReplyAt = new Map();
    this.lastUserReplyAt = new Map();

    this.queue = [];
    this.busy = false;
    this.activeJobAuthorId = null;
    this.stopping = false;
  }

  get systemPrompt() {
    return this.backend.systemPrompt;
  }

  async check() {
    const llmHealth = await this.backend.health();
    const summary = {
      token_set: Boolean(this.cfg.token),
      token_masked: maskToken(this.cfg.token),
      token_user_id: this.cfg.tokenUserId,
      channels: this.cfg.channels,
      trigger_mode: this.cfg.triggerMode,
      allow_mentions: this.cfg.allowMentions,
      dry_run: this.cfg.dryRun,
      ...this.backend.statusSummary(llmHealth),
    };
    this.log.info("check", summary);
    return summary;
  }

  async start() {
    if (!this.cfg.token) throw new Error("DISCORD_TOKEN is required");
    if (this.cfg.channels.length === 0) {
      throw new Error("DISCORD_CHANNELS must contain at least one numeric channel ID");
    }

    const llmHealth = await this.backend.health();
    if (!llmHealth.ok) {
      throw new Error(
        "LLM backend (" +
          this.backend.name +
          ") unhealthy: HTTP " +
          llmHealth.status +
          " " +
          String(llmHealth.body || "").slice(0, 160)
      );
    }
    this.log.info("llm_ready", this.backend.readyLogMeta());

    const me = await this.api.fetchCurrentUser();
    if (me?.id) this.selfUserId = me.id;
    this.selfUsername = me?.username || null;
    this.selfNames = [me?.global_name, me?.username].filter(Boolean);
    this.backend.onReady({
      selfUserId: this.selfUserId,
      selfUsername: this.selfUsername,
      selfNames: this.selfNames,
    });
    this.log.info("discord_auth_ok", {
      backend: this.backend.name,
      selfUserId: this.selfUserId,
      username: this.selfUsername,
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
        await this.backend.onChannelResolved({
          channelId: chId,
          guildId,
          api: this.api,
          log: this.log,
        });
        if (this.backend.seedLimit > 0) {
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
      if (data?.user?.username && !this.selfUsername) {
        this.selfUsername = data.user.username;
        this.backend.onReady({
          selfUserId: this.selfUserId,
          selfUsername: this.selfUsername,
          selfNames: this.selfNames,
        });
      }
      this.log.info("gateway_ready", {
        type,
        backend: this.backend.name,
        selfUserId: this.selfUserId,
      });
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
      else if (type === "MESSAGE_REACTION_ADD") this._onReaction(data, 1);
      else if (type === "MESSAGE_REACTION_REMOVE") this._onReaction(data, -1);
      else if (type === "GUILD_MEMBER_LIST_UPDATE") this._onMemberListUpdate(data);
    });

    this.gateway.connect();
  }

  async _seedChannel(channelId) {
    try {
      const guildId = this.channelGuildMap.get(channelId) || null;
      const msgs = await this.api.fetchMessages(channelId, this.backend.seedLimit);
      if (!Array.isArray(msgs)) return;
      for (const m of msgs.reverse()) {
        this.context.rememberMessageUsers(channelId, m, this.selfUserId);
        if (!m?.content || looksEncrypted(m.content)) continue;
        this.backend.onRawMessage({ guildId, raw: m.content });
        const isSelf = m.author?.id === this.selfUserId;
        const text = normalizeDiscordText(m.content, m, this.selfUserId, {
          participants: this.context.getParticipants(channelId),
          maxChars: this.backend.maxMsgChars,
        });
        if (!text) continue;
        const parsedTs = m.timestamp ? Date.parse(m.timestamp) : NaN;
        if (isSelf && m.id) this._rememberSentId(m.id);
        this.context.record(channelId, {
          id: m.id,
          role: isSelf ? "assistant" : "user",
          author: isSelf ? null : resolveAuthorHandle(m),
          text,
          replyToId: getReplyToId(m),
          addressedToSelf: !isSelf && this._shouldRespond(m),
          ts: Number.isFinite(parsedTs) ? parsedTs : Date.now(),
        });
        if (Array.isArray(m.reactions)) {
          for (const r of m.reactions) {
            if (r?.emoji && Number.isFinite(r.count) && r.count > 0) {
              this.backend.onReaction({
                channelId,
                messageId: m.id,
                emoji: r.emoji,
                delta: r.count,
                context: this.context,
              });
            }
          }
        }
      }
      this.log.debug("channel_seeded", { channelId, count: msgs.length });
    } catch (err) {
      this.log.warn("channel_seed_failed", { channelId, error: err.message });
    }
  }

  _recordReferencedIfMissing(channelId, refMsg) {
    if (!refMsg?.id || this.context.hasMessage(channelId, refMsg.id)) return;
    if (!refMsg.content || looksEncrypted(refMsg.content)) return;
    this.context.rememberMessageUsers(channelId, refMsg, this.selfUserId);
    const isSelf = refMsg.author?.id === this.selfUserId;
    const text = normalizeDiscordText(refMsg.content, refMsg, this.selfUserId, {
      participants: this.context.getParticipants(channelId),
      maxChars: this.backend.maxMsgChars,
    });
    if (!text) return;
    const parsedTs = refMsg.timestamp ? Date.parse(refMsg.timestamp) : NaN;
    this.context.record(channelId, {
      id: refMsg.id,
      role: isSelf ? "assistant" : "user",
      author: isSelf ? null : resolveAuthorHandle(refMsg),
      text,
      replyToId: getReplyToId(refMsg),
      ts: Number.isFinite(parsedTs) ? parsedTs : Date.now(),
    });
  }

  _onReaction(d, delta) {
    const chId = d?.channel_id;
    if (!chId || !this.cfg.channelSet.has(chId) || !d.message_id || !d.emoji) return;
    this.backend.onReaction({
      channelId: chId,
      messageId: d.message_id,
      emoji: d.emoji,
      delta,
      context: this.context,
    });
  }

  _onMessageUpdate(d) {
    const chId = d.channel_id;
    if (!chId || !this.cfg.channelSet.has(chId) || !d.content) return;
    this.context.rememberMessageUsers(chId, d, this.selfUserId);
    if (looksEncrypted(d.content)) return;
    const isSelf = d.author?.id === this.selfUserId;
    const text = normalizeDiscordText(d.content, d, this.selfUserId, {
      participants: this.context.getParticipants(chId),
      maxChars: this.backend.maxMsgChars,
    });
    if (!text) return;
    this.context.record(chId, {
      id: d.id,
      role: isSelf ? "assistant" : "user",
      author: isSelf ? null : resolveAuthorHandle(d),
      text,
      replyToId: getReplyToId(d),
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

    const explicitIds = [...raw.matchAll(/<@!?(\d+)>/g)].map((m) => m[1]);
    const explicitSelf = Boolean(this.selfUserId && explicitIds.includes(this.selfUserId));
    const leadOtherMatch = raw.match(/^(?:(?:hey|yo|oi|sup|hi)\s+)?<@!?(\d+)>/i);
    const addressedToOther = Boolean(
      leadOtherMatch && this.selfUserId && leadOtherMatch[1] !== this.selfUserId
    );

    if (addressedToOther) return false;

    const refId = getReplyToId(msg);
    const repliedToSelf =
      msg?.referenced_message?.author?.id === this.selfUserId ||
      Boolean(refId && this.sentMessageIds.has(refId));
    if (repliedToSelf) return true;

    const mentioned =
      explicitSelf ||
      (Array.isArray(msg.mentions) && msg.mentions.some((u) => u?.id === this.selfUserId));
    return mentioned;
  }

  _rememberSentId(id) {
    if (!id) return;
    this.sentMessageIds.add(id);
    if (this.sentMessageIds.size > 300) {
      const oldest = this.sentMessageIds.values().next().value;
      if (oldest) this.sentMessageIds.delete(oldest);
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

  _onMessageCreate(msg) {
    const chId = msg.channel_id;
    if (!chId || !this.cfg.channelSet.has(chId)) return;
    if (msg.id && this._rememberSeenId(msg.id)) return;

    const authorId = msg?.author?.id;
    if (!authorId) return;

    this.context.rememberMessageUsers(chId, msg, this.selfUserId);

    const raw = String(msg.content || "").trim();
    if (!raw || looksEncrypted(raw)) return;

    const guildId = msg.guild_id || this.channelGuildMap.get(chId) || null;
    this.backend.onRawMessage({ guildId, raw });

    const replyToId = getReplyToId(msg);

    if (authorId === this.selfUserId) {
      if (msg.member?.nick && !this.selfNames.includes(msg.member.nick)) {
        this.selfNames.push(msg.member.nick);
      }
      const selfText = normalizeDiscordText(raw, msg, this.selfUserId, {
        participants: this.context.getParticipants(chId),
        maxChars: this.backend.maxMsgChars,
      });
      if (selfText) {
        this.context.record(chId, { id: msg.id, role: "assistant", text: selfText, replyToId });
      }
      return;
    }

    if (!this.cfg.allowBots && (msg.author?.bot || msg.webhook_id)) return;

    if (msg.referenced_message) {
      this._recordReferencedIfMissing(chId, msg.referenced_message);
    }

    let cleanText = normalizeDiscordText(raw, msg, this.selfUserId, {
      participants: this.context.getParticipants(chId),
      maxChars: this.backend.maxMsgChars,
    });
    if (this.cfg.triggerMode === "prefix" && cleanText.startsWith(this.cfg.prefix)) {
      cleanText = cleanText.slice(this.cfg.prefix.length).trim();
    }
    const shouldRespond = this._shouldRespond(msg);
    if (!cleanText) {
      if (replyToId && shouldRespond) {
        cleanText = "(pinged)";
      } else {
        return;
      }
    }

    const authorHandle = resolveAuthorHandle(msg);
    this.context.record(chId, {
      id: msg.id,
      role: "user",
      author: authorHandle,
      text: cleanText,
      replyToId,
      addressedToSelf: shouldRespond,
    });

    if (!shouldRespond) return;

    const rate = this.backend.rate;
    const now = Date.now();
    const lastCh = this.lastChannelReplyAt.get(chId) || 0;
    const bypassBusyChannelCd = Boolean(
      this.busy && this.activeJobAuthorId && authorId !== this.activeJobAuthorId
    );
    if (!bypassBusyChannelCd && now - lastCh < rate.channelCooldownMs) {
      this.log.debug("cooldown_channel_skip", {
        chId,
        waitMs: rate.channelCooldownMs - (now - lastCh),
      });
      return;
    }
    const lastU = this.lastUserReplyAt.get(authorId) || 0;
    if (now - lastU < rate.userCooldownMs) {
      this.log.debug("cooldown_user_skip", {
        authorId,
        waitMs: rate.userCooldownMs - (now - lastU),
      });
      return;
    }

    const guardCheck = this.backend.canEnqueue({ channelId: chId, authorId });
    if (!guardCheck.ok) {
      this.log.warn("backend_guard_skip", {
        chId,
        authorId,
        reason: guardCheck.reason,
      });
      return;
    }

    const job = {
      channelId: chId,
      guildId,
      messageId: msg.id,
      authorId,
      authorHandle,
      enqueuedAt: now,
      prevChannelReplyAt: lastCh,
      prevUserReplyAt: lastU,
    };
    job.slotKey = this.backend.queueSlotKey(job);

    const existingIdx = this.queue.findIndex((j) => j.slotKey === job.slotKey);
    if (existingIdx >= 0) {
      this.queue[existingIdx] = job;
    } else if (this.queue.length >= rate.maxQueueDepth) {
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
        this.activeJobAuthorId = job.authorId;
        const rate = this.backend.rate;

        if (Date.now() - job.enqueuedAt > rate.maxJobAgeMs) {
          this.log.warn("stale_job_drop", {
            channelId: job.channelId,
            messageId: job.messageId,
            ageMs: Date.now() - job.enqueuedAt,
          });
          continue;
        }

        const gate = this.backend.checkBeforeGenerate(job);
        if (!gate.ok) {
          this.log.warn(gate.event || "backend_gate_skip", gate.meta || { channelId: job.channelId });
          continue;
        }

        if (this.cfg.typing && !this.cfg.dryRun) {
          this.api.triggerTyping(job.channelId).catch(() => {});
        }

        let gen;
        try {
          gen = await this.backend.generate(job, {
            context: this.context,
            selfUsername: this.selfUsername,
            selfNames: this.selfNames,
            gate,
          });
        } catch (err) {
          if (this.lastChannelReplyAt.get(job.channelId) === job.enqueuedAt) {
            this.lastChannelReplyAt.set(job.channelId, job.prevChannelReplyAt || 0);
          }
          if (this.lastUserReplyAt.get(job.authorId) === job.enqueuedAt) {
            this.lastUserReplyAt.set(job.authorId, job.prevUserReplyAt || 0);
          }
          const isUnreachable = /ECONNREFUSED|fetch failed/i.test(
            String(err?.cause?.message || err?.message || "")
          );
          this.log.warn(isUnreachable ? "llm_unreachable" : "llm_error", {
            backend: this.backend.name,
            channelId: job.channelId,
            messageId: job.messageId,
            error: err.message,
          });
          continue;
        }

        if (gen?.skip) {
          this.log.warn(gen.skip, {
            channelId: job.channelId,
            messageId: job.messageId,
            ...(gen.meta || {}),
          });
          continue;
        }

        const finalText = gen?.text || "";
        const reaction = gen?.reaction || null;
        if (!finalText && !reaction) {
          this.log.warn("llm_empty_reply", {
            channelId: job.channelId,
            messageId: job.messageId,
            ...(gen?.meta || {}),
          });
          continue;
        }

        this.lastChannelReplyAt.set(job.channelId, Date.now());
        this.lastUserReplyAt.set(job.authorId, Date.now());

        if (this.cfg.dryRun) {
          this.log.info("dry_run_reply", {
            channelId: job.channelId,
            replyTo: job.messageId,
            content: finalText || null,
            reaction,
            ...(gen.meta || {}),
          });
          if (finalText) {
            this.context.record(job.channelId, {
              id: "dry-" + Date.now(),
              role: "assistant",
              text: finalText,
              replyToId: job.messageId,
            });
          }
          this.backend.afterSend(job);
          continue;
        }

        let didDeliver = false;
        if (finalText) {
          try {
            const sent = await this.api.sendMessage(job.channelId, finalText, {
              replyToMessageId: this.cfg.replyReference ? job.messageId : null,
              replyToGuildId: this.cfg.replyReference ? job.guildId : null,
            });
            didDeliver = true;
            const firstId = sent?.[0]?.id || null;
            for (const s of sent || []) {
              if (s?.id) {
                this._rememberSentId(s.id);
                this._rememberSeenId(s.id);
              }
            }
            this.context.record(job.channelId, {
              id: firstId,
              role: "assistant",
              text:
                normalizeDiscordText(finalText, null, this.selfUserId, {
                  participants: this.context.getParticipants(job.channelId),
                  maxChars: this.backend.maxMsgChars,
                }) || finalText,
              replyToId: job.messageId,
            });
            this.log.info("reply_sent", {
              channelId: job.channelId,
              sentId: firstId,
              chunks: sent.length,
              reaction,
              ...(gen.meta || {}),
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
            this.log.warn(isAutoMod ? "discord_automod_blocked" : "discord_send_error", {
              channelId: job.channelId,
              messageId: job.messageId,
              status: err instanceof HttpError ? err.status : null,
              discordCode: err instanceof HttpError ? err.discordCode : null,
              error: err.message,
            });
            continue;
          }
        }

        if (reaction) {
          try {
            await this.api.addReaction(job.channelId, job.messageId, reaction);
            didDeliver = true;
            if (!finalText) {
              this.log.info("reaction_sent", {
                channelId: job.channelId,
                messageId: job.messageId,
                reaction,
                ...(gen.meta || {}),
              });
            }
          } catch (err) {
            this.log.warn("discord_reaction_error", {
              channelId: job.channelId,
              messageId: job.messageId,
              reaction,
              error: err.message,
            });
          }
        }

        if (didDeliver) {
          this.backend.afterSend(job);
        }
      }
    } finally {
      this.activeJobAuthorId = null;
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
    process.stderr.write("FATAL: " + err.message + "\n");
    process.exit(1);
  });
}
