// Isolated cloud backend using direct Google AI Studio native v1beta generateContent,
// multi-person transcripts, per-person queue slots, MeltdownGuard, and optional EmojiGuard.
// Deliberately skips the local NPU thermal gate.
import { maskToken } from "./config.mjs";
import { CloudLlmClient } from "./cloud_client.mjs";
import {
  EmojiGuard,
  MeltdownGuard,
  addReactionToStore,
  buildCloudTranscript,
  composeCloudSystemPrompt,
  isHeavy,
  splitReactionDirective,
} from "./cloud_guards.mjs";
import { resolveOutgoingMentions, stripEchoedSpeakerPrefix } from "./context.mjs";

export class CloudBackend {
  constructor(cfg) {
    this.name = "cloud";
    this.cfg = cfg;
    this.client = new CloudLlmClient(cfg.cloud);
    this.emojis = new EmojiGuard();
    this.guard = new MeltdownGuard(cfg.cloud.guards);
    this.selfUsername = null;
    this.systemPrompt = this._composeSystemPrompt(null);
  }

  get seedLimit() {
    return this.cfg.cloud.context.seedLimit;
  }

  get maxMsgChars() {
    return this.cfg.cloud.context.maxMsgChars;
  }

  get rate() {
    return this.cfg.cloud.rate;
  }

  _composeSystemPrompt(selfHandle) {
    return composeCloudSystemPrompt({
      persona: this.cfg.cloud.systemPrompt,
      selfHandle,
      ownerHandle: this.cfg.cloud.ownerHandle,
      allowMentions: this.cfg.allowMentions,
      emojisEnabled: this.cfg.cloud.emojisEnabled,
      reactionsEnabled: this.cfg.cloud.reactionsEnabled,
    });
  }

  async health() {
    return this.client.health();
  }

  readyLogMeta() {
    return {
      backend: this.name,
      apiBase: this.cfg.cloud.apiBase,
      keyName: this.cfg.cloud.keyName || "unset",
      fastModels: this.cfg.cloud.models.fast.length,
      smartModels: this.cfg.cloud.models.smart.length,
      emojisEnabled: this.cfg.cloud.emojisEnabled,
      reactionsEnabled: this.cfg.cloud.reactionsEnabled,
    };
  }

  statusSummary(healthObj) {
    return {
      backend: this.name,
      cloud_api_base: this.cfg.cloud.apiBase,
      cloud_key_name: this.cfg.cloud.keyName || "<unset>",
      cloud_key_masked: maskToken(this.cfg.cloud.apiKey),
      cloud_models: this.cfg.cloud.models,
      cloud_emojis_enabled: this.cfg.cloud.emojisEnabled,
      cloud_reactions_enabled: this.cfg.cloud.reactionsEnabled,
      llm_health: healthObj,
      thermal: { skipped: true, reason: "cloud_mode" },
    };
  }

  onReady({ selfUsername }) {
    this.selfUsername = selfUsername || null;
    this.systemPrompt = this._composeSystemPrompt(this.selfUsername);
  }

  async onChannelResolved({ guildId, api, log }) {
    if (!this.cfg.cloud.emojisEnabled || !guildId || this.emojis.hasGuild(guildId)) return;
    try {
      const list = await api.fetchGuildEmojis(guildId);
      this.emojis.load(guildId, list);
      log?.debug("cloud_guild_emojis_loaded", {
        guildId,
        usable: this.emojis.guilds.get(guildId)?.size ?? 0,
      });
    } catch (err) {
      log?.warn("cloud_guild_emojis_failed", { guildId, error: err.message });
    }
  }

  onRawMessage({ guildId, raw }) {
    if (this.cfg.cloud.emojisEnabled && guildId && raw) {
      this.emojis.note(guildId, raw);
    }
  }

  onReaction({ channelId, messageId, emoji, delta, context }) {
    addReactionToStore(context, channelId, messageId, emoji, delta);
  }

  canEnqueue(job) {
    const reason = this.guard.blockReason(job.channelId, job.authorId);
    return { ok: !reason, reason };
  }

  queueSlotKey(job) {
    return job.channelId + ":" + job.authorId;
  }

  checkBeforeGenerate() {
    // Cloud inference runs off-device: deliberately bypass local NPU thermal gate.
    return { ok: true, temps: null };
  }

  async generate(job, { context, selfNames }) {
    const heavy = isHeavy(context, job.channelId, job.messageId);
    const emojiNames =
      this.cfg.cloud.emojisEnabled && job.guildId
        ? this.emojis.shortlist(job.guildId, this.cfg.cloud.emojiShortlistMax)
        : [];

    const messages = buildCloudTranscript(context, job.channelId, this.systemPrompt, {
      targetMessageId: job.messageId,
      maxMessages: this.cfg.cloud.context.maxMessages,
      maxChars: this.cfg.cloud.context.maxChars,
      ttlMs: this.cfg.cloud.context.ttlMs,
      maxOwnLines: this.cfg.cloud.context.maxOwnLines,
      emojiNames,
    });
    if (messages.length < 2) {
      return { skip: "prompt_empty_skip" };
    }

    const result = await this.client.chat(messages, { heavy });
    const split = this.cfg.cloud.reactionsEnabled
      ? splitReactionDirective(result.content)
      : { text: result.content, react: null };

    let text = stripEchoedSpeakerPrefix(split.text, {
      authorNames: [job.authorHandle, ...context.getUserAliases(job.channelId, job.authorId)],
      selfNames,
    });

    if (text) {
      text = this.guard.clean(text, { heavy, channelId: job.channelId });
    }

    if (text) {
      if (this.cfg.cloud.emojisEnabled) {
        text = this.emojis.render(text, job.guildId, job.channelId);
      } else {
        text = text
          .replace(/<a?:\w+:\d+>|(?<!\S):\w*[A-Za-z]\w*:(?![^\s.,!?])/g, "")
          .replace(/[ \t]{2,}/g, " ")
          .trim();
      }
    }

    if (text && this.cfg.allowMentions) {
      text = resolveOutgoingMentions(text, context.getParticipants(job.channelId), {
        skipUserId: this.cfg.replyReference ? job.authorId : null,
      });
      text = this.guard.capMentions(text);
    }

    const onlyReaction = !text && Boolean(split.react);
    const reaction =
      this.cfg.cloud.reactionsEnabled && split.react
        ? this.emojis.reaction(split.react, job.guildId, job.channelId, onlyReaction)
        : null;

    if (!text && !reaction) {
      return {
        skip: "llm_empty_reply",
        meta: { model: result.model, heavy, elapsedMs: result.elapsedMs },
      };
    }

    return {
      text,
      reaction,
      meta: {
        backend: this.name,
        model: result.model,
        thinkingLevel: result.thinkingLevel,
        heavy,
        elapsedMs: result.elapsedMs,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        thoughtsTokens: result.thoughtsTokens,
      },
    };
  }

  afterSend(job) {
    this.guard.count(job.channelId, job.authorId);
  }
}
