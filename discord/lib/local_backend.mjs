// Isolated local Hexagon NPU backend preserving the verified Phase 2 dark-roast-9b pipeline:
// reply-chain-first memory, strict alternation, static KV prompt, NPU thermal gate,
// single-slot per-channel queue, zero emoji scraping, and zero reactions.
import { LocalLlmClient } from "./llm_client.mjs";
import { checkThermalGate } from "./thermal.mjs";
import { resolveOutgoingMentions, stripEchoedSpeakerPrefix } from "./context.mjs";

export class LocalBackend {
  constructor(cfg) {
    this.name = "local";
    this.cfg = cfg;
    this.llm = new LocalLlmClient(cfg.llm);
    this.systemPrompt = this._composeStaticSystemPrompt();
    this.thermalPausedUntil = 0;
  }

  get seedLimit() {
    return this.cfg.context.seedLimit;
  }

  get maxMsgChars() {
    return this.cfg.context.maxMsgChars;
  }

  get rate() {
    return this.cfg.rate;
  }

  _composeStaticSystemPrompt() {
    const base = this.cfg.llm.systemPrompt.trim();
    const rule = this.cfg.allowMentions
      ? "Reply directly without a speaker prefix. If told to ping someone, you must write their exact @handle including the @ symbol."
      : "Reply directly without a speaker prefix.";
    return base ? `${base}\n${rule}` : rule;
  }

  async health() {
    return this.llm.health();
  }

  readyLogMeta() {
    return {
      backend: this.name,
      baseUrl: this.cfg.llm.baseUrl,
      model: this.cfg.llm.model,
    };
  }

  statusSummary(healthObj) {
    return {
      backend: this.name,
      llm_base_url: this.cfg.llm.baseUrl,
      llm_model: this.cfg.llm.model,
      llm_max_tokens: this.cfg.llm.maxTokens,
      llm_health: healthObj,
      thermal: checkThermalGate(this.cfg.thermal),
    };
  }

  onReady() {
    // Keep static per-process KV prompt unchanged (never inject self handle).
    this.systemPrompt = this._composeStaticSystemPrompt();
  }

  async onChannelResolved() {}

  onRawMessage() {}

  onReaction() {}

  canEnqueue() {
    return { ok: true, reason: null };
  }

  queueSlotKey(job) {
    return job.channelId;
  }

  checkBeforeGenerate(job, now = Date.now()) {
    if (now < this.thermalPausedUntil) {
      return {
        ok: false,
        event: "thermal_cooldown_skip",
        meta: {
          channelId: job.channelId,
          messageId: job.messageId,
          remainingMs: this.thermalPausedUntil - now,
        },
      };
    }
    const gate = checkThermalGate(this.cfg.thermal);
    if (!gate.ok) {
      this.thermalPausedUntil = now + this.cfg.thermal.cooldownMs;
      return {
        ok: false,
        event: "thermal_gate_tripped",
        meta: {
          channelId: job.channelId,
          messageId: job.messageId,
          reason: gate.reason,
          pauseMs: this.cfg.thermal.cooldownMs,
        },
      };
    }
    return { ok: true, temps: gate.temps };
  }

  async generate(job, { context, selfUsername, selfNames, gate }) {
    const messages = context.buildPromptMessages(job.channelId, this.systemPrompt, {
      targetMessageId: job.messageId,
      selfHandle: selfUsername,
    });
    if (messages.length < 2) {
      return { skip: "prompt_empty_skip" };
    }

    const result = await this.llm.chat(messages);
    let finalText = stripEchoedSpeakerPrefix(result.content, {
      authorNames: [job.authorHandle, ...context.getUserAliases(job.channelId, job.authorId)],
      selfNames,
    });

    if (finalText && this.cfg.allowMentions) {
      finalText = resolveOutgoingMentions(finalText, context.getParticipants(job.channelId), {
        skipUserId: this.cfg.replyReference ? job.authorId : null,
      });
    }

    if (!finalText) {
      return {
        skip: "llm_empty_reply",
        meta: { elapsedMs: result.elapsedMs },
      };
    }

    return {
      text: finalText,
      reaction: null,
      meta: {
        backend: this.name,
        model: this.cfg.llm.model,
        elapsedMs: result.elapsedMs,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        temps: gate?.temps ?? null,
      },
    };
  }

  afterSend() {}
}
