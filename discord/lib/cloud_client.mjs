// Direct native Google AI Studio v1beta generateContent client (zero dependencies).
// Uses x-goog-api-key header, safetySettings=OFF, explicit thinkingConfig, thought-part
// stripping, per-model cooldowns on 429/404/5xx, and immediate fast-fail on invalid keys.
import { stripThinkTags } from "./llm_client.mjs";

export const DEFAULT_CLOUD_API_BASE = "https://generativelanguage.googleapis.com/v1beta";

export const SAFETY_SETTINGS_OFF = Object.freeze([
  { category: "HARM_CATEGORY_HARASSMENT", threshold: "OFF" },
  { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "OFF" },
  { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "OFF" },
  { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "OFF" },
]);

const SAFETY_FINISH_REASONS = new Set([
  "SAFETY",
  "PROHIBITED_CONTENT",
  "BLOCKLIST",
  "SPII",
  "RECITATION",
]);

export function parseModelSpec(entry, defaultLevel = "MINIMAL") {
  const raw = String(entry || "").trim();
  if (!raw) return null;
  const idx = raw.lastIndexOf(":");
  if (idx > 0) {
    const model = raw.slice(0, idx).trim();
    const level = raw.slice(idx + 1).trim().toUpperCase();
    if (["MINIMAL", "LOW", "MEDIUM", "HIGH", "XHIGH"].includes(level)) {
      return { model, thinkingLevel: level };
    }
  }
  return { model: raw, thinkingLevel: defaultLevel };
}

export function cooldownMsForStatus(status, bodyText = "", retryAfterHeader = null) {
  if (status === 429) {
    if (/PerDay|GenerateRequestsPerDay/i.test(bodyText)) return 3600000;
    const m = String(bodyText).match(/"retryDelay"\s*:\s*"([\d.]+)s"/);
    if (m) return Math.max(5000, Math.ceil(Number(m[1]) * 1000));
    if (retryAfterHeader) {
      const secs = Number.parseFloat(retryAfterHeader);
      if (Number.isFinite(secs) && secs > 0) return Math.max(5000, Math.ceil(secs * 1000));
    }
    return 60000;
  }
  if (status === 404) return 21600000; // 6h
  if (status >= 500) return 30000;
  return 600000; // 10m for per-model 4xx
}

function isInvalidKeyError(status, bodyText = "") {
  if (status === 401) return true;
  if (status === 403 && /API_KEY|permission denied|invalid/i.test(bodyText)) return true;
  return /API_KEY_INVALID|API key not valid|API key expired/i.test(bodyText);
}

export function buildGenerateContentBody(
  messages,
  { model, thinkingLevel = "MINIMAL", maxOutputTokens = 512, temperature = null } = {}
) {
  const isGemma = /^gemma-/i.test(String(model || ""));
  let systemText = "";
  const contents = [];

  for (const m of messages || []) {
    if (!m || typeof m.content !== "string") continue;
    const text = m.content.trim();
    if (!text) continue;
    if (m.role === "system") {
      systemText = systemText ? systemText + "\n\n" + text : text;
      continue;
    }
    contents.push({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text }],
    });
  }

  if (contents.length === 0) {
    contents.push({ role: "user", parts: [{ text: systemText || "hi" }] });
    systemText = "";
  }

  // Gemma endpoints may reject systemInstruction; fold cleanly into the opening user turn.
  if (isGemma && systemText) {
    const first = contents[0];
    if (first.role === "user") {
      first.parts[0].text = systemText + "\n\n" + first.parts[0].text;
    } else {
      contents.unshift({ role: "user", parts: [{ text: systemText }] });
    }
    systemText = "";
  }

  const effectiveLevel = String(thinkingLevel || "MINIMAL").toUpperCase();
  const safeMaxTokens =
    effectiveLevel !== "MINIMAL" ? Math.max(512, maxOutputTokens) : Math.max(64, maxOutputTokens);

  const generationConfig = {
    maxOutputTokens: safeMaxTokens,
    thinkingConfig: {
      thinkingLevel: effectiveLevel,
    },
  };
  if (Number.isFinite(temperature)) {
    generationConfig.temperature = temperature;
  }

  const body = {
    contents,
    safetySettings: SAFETY_SETTINGS_OFF,
    generationConfig,
  };
  if (systemText) {
    body.systemInstruction = { parts: [{ text: systemText }] };
  }
  return body;
}

export function extractVisibleText(data) {
  const blockReason = data?.promptFeedback?.blockReason;
  if (blockReason) {
    return { text: "", blocked: true, finishReason: blockReason, thoughtParts: 0 };
  }
  const cand = data?.candidates?.[0];
  const finishReason = cand?.finishReason || null;
  const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
  let thoughtParts = 0;
  const visible = [];
  for (const part of parts) {
    if (!part || typeof part.text !== "string") continue;
    if (part.thought === true) {
      thoughtParts++;
      continue;
    }
    visible.push(part.text);
  }
  const joined = visible.join("");
  const cleaned = stripThinkTags(
    joined.replace(/<thought>[\s\S]*?(?:<\/thought>|$)/gi, "")
  );
  const blocked = !cleaned && Boolean(finishReason && SAFETY_FINISH_REASONS.has(finishReason));
  return { text: cleaned, blocked, finishReason, thoughtParts };
}

export class CloudLlmClient {
  constructor({
    apiBase = DEFAULT_CLOUD_API_BASE,
    apiKey = "",
    models = {},
    casualMaxTokens = 512,
    heavyMaxTokens = 1536,
    temperature = null,
    timeoutMs = 35000,
    deadlineMs = 75000,
  } = {}) {
    this.apiBase = String(apiBase || DEFAULT_CLOUD_API_BASE).replace(/\/+$/, "");
    this.apiKey = String(apiKey || "").trim();
    this.models = {
      fast: (models.fast || []).map((m) => parseModelSpec(m, "MINIMAL")).filter(Boolean),
      smart: (models.smart || []).map((m) => parseModelSpec(m, "LOW")).filter(Boolean),
      last: (models.last || []).map((m) => parseModelSpec(m, "MINIMAL")).filter(Boolean),
    };
    this.casualMaxTokens = casualMaxTokens;
    this.heavyMaxTokens = heavyMaxTokens;
    this.temperature = temperature;
    this.timeoutMs = timeoutMs;
    this.deadlineMs = deadlineMs;
    this.coolUntil = new Map();
  }

  _headers(hasJsonBody = false) {
    const h = { "x-goog-api-key": this.apiKey };
    if (hasJsonBody) h["Content-Type"] = "application/json";
    return h;
  }

  _buildLadder(heavy) {
    const raw = heavy
      ? [...this.models.smart, ...this.models.fast, ...this.models.last]
      : [
          ...this.models.fast,
          ...this.models.smart.map((s) => ({
            model: s.model,
            thinkingLevel: /^gemini-3\.[78]-flash/i.test(s.model) ? "LOW" : "MINIMAL",
          })),
          ...this.models.last,
        ];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      if (!item?.model || seen.has(item.model)) continue;
      seen.add(item.model);
      out.push(item);
    }
    return out;
  }

  async health() {
    if (!this.apiKey) {
      return { ok: false, status: 0, body: "Missing cloud API key (run: bot key add default)" };
    }
    const res = await fetch(this.apiBase + "/models?pageSize=1", {
      method: "GET",
      headers: this._headers(false),
      signal: AbortSignal.timeout(10000),
    });
    const text = await res.text();
    if (res.ok) {
      return { ok: true, status: res.status, body: "ok" };
    }
    return { ok: false, status: res.status, body: text.slice(0, 200) };
  }

  async chat(messages, { heavy = false } = {}) {
    if (!this.apiKey) {
      throw new Error("Cloud API key missing");
    }
    const t0 = Date.now();
    const ladder = this._buildLadder(heavy);
    const maxOutputTokens = heavy ? this.heavyMaxTokens : this.casualMaxTokens;
    let lastWhy = "every model is cooling down";

    for (const spec of ladder) {
      const now = Date.now();
      if ((this.coolUntil.get(spec.model) || 0) > now) continue;
      const left = this.deadlineMs - (now - t0);
      if (left < 3000) break;

      const body = buildGenerateContentBody(messages, {
        model: spec.model,
        thinkingLevel: spec.thinkingLevel,
        maxOutputTokens,
        temperature: this.temperature,
      });

      const url = this.apiBase + "/models/" + encodeURIComponent(spec.model) + ":generateContent";
      let res;
      let text = "";
      let data = null;
      try {
        res = await fetch(url, {
          method: "POST",
          headers: this._headers(true),
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(Math.min(this.timeoutMs, left)),
        });
        text = await res.text();
        if (res.ok) data = JSON.parse(text);
      } catch (err) {
        this.coolUntil.set(spec.model, Date.now() + 30000);
        lastWhy = spec.model + ": " + err.message;
        continue;
      }

      if (!res.ok) {
        lastWhy = spec.model + ": HTTP " + res.status + " " + text.slice(0, 160);
        if (isInvalidKeyError(res.status, text)) {
          throw new Error("Cloud API key invalid (" + lastWhy + ")");
        }
        const cool = cooldownMsForStatus(res.status, text, res.headers.get("retry-after"));
        this.coolUntil.set(spec.model, Date.now() + cool);
        continue;
      }

      const extracted = extractVisibleText(data);
      if (extracted.blocked) {
        throw new Error(spec.model + ": blocked (" + extracted.finishReason + ")");
      }
      if (!extracted.text) {
        lastWhy = spec.model + ": empty reply (finish=" + (extracted.finishReason || "unknown") + ")";
        continue;
      }

      const usage = data?.usageMetadata || {};
      return {
        content: extracted.text,
        model: spec.model,
        thinkingLevel: spec.thinkingLevel,
        heavy,
        elapsedMs: Date.now() - t0,
        promptTokens: usage.promptTokenCount ?? null,
        completionTokens: usage.candidatesTokenCount ?? null,
        thoughtsTokens: usage.thoughtsTokenCount ?? null,
        finishReason: extracted.finishReason,
      };
    }

    throw new Error("Cloud fallback exhausted: " + lastWhy);
  }
}
