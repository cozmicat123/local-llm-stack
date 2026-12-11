// Pure OpenAI HTTP client talking ONLY to the decoupled llm/ boundary.

export function stripThinkTags(text) {
  return String(text || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .replace(/^[\s\S]*?<\/think>/gi, "")
    .trim();
}

export class LocalLlmClient {
  constructor({
    baseUrl,
    model,
    maxTokens = 110,
    temperature = 0.7,
    topP = 0.8,
    topK = 20,
    repeatPenalty = 1.1,
    presencePenalty = 0.2,
    timeoutMs = 45000,
  }) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.model = model;
    this.maxTokens = maxTokens;
    this.temperature = temperature;
    this.topP = topP;
    this.topK = topK;
    this.repeatPenalty = repeatPenalty;
    this.presencePenalty = presencePenalty;
    this.timeoutMs = timeoutMs;
  }

  buildPayload(messages) {
    const payload = {
      model: this.model,
      messages,
      max_tokens: this.maxTokens,
      temperature: this.temperature,
      top_p: this.topP,
      top_k: this.topK,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
    };
    if (Number.isFinite(this.repeatPenalty) && this.repeatPenalty > 0) {
      payload.repeat_penalty = this.repeatPenalty;
    }
    if (Number.isFinite(this.presencePenalty) && this.presencePenalty !== 0) {
      payload.presence_penalty = this.presencePenalty;
    }
    return payload;
  }

  async health() {
    const res = await fetch(`${this.baseUrl}/health`, {
      signal: AbortSignal.timeout(5000),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { ok: res.ok, status: res.status, body: json || text };
  }

  async chat(messages) {
    const t0 = Date.now();
    const payload = this.buildPayload(messages);

    const res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`LLM HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    const data = JSON.parse(text);
    const choice = data?.choices?.[0] || {};
    const reply = stripThinkTags(choice?.message?.content ?? "");
    const usage = data?.usage || {};
    return {
      content: reply,
      elapsedMs: Date.now() - t0,
      promptTokens: usage.prompt_tokens ?? null,
      completionTokens: usage.completion_tokens ?? null,
      finishReason: choice.finish_reason ?? null,
    };
  }
}
