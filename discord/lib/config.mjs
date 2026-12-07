import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DISCORD_DIR = path.resolve(__dirname, "..");

export function parseEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  const raw = fs.readFileSync(filePath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function getStr(env, key, def = "") {
  const v = env[key];
  return v !== undefined && v !== "" ? String(v) : def;
}

function getBool(env, key, def = false) {
  const v = env[key];
  if (v === undefined || v === "") return def;
  const s = String(v).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off"].includes(s)) return false;
  return def;
}

function getInt(env, key, def) {
  const v = env[key];
  if (v === undefined || v === "") return def;
  const n = Number.parseInt(String(v), 10);
  return Number.isFinite(n) ? n : def;
}

function getFloat(env, key, def) {
  const v = env[key];
  if (v === undefined || v === "") return def;
  const n = Number.parseFloat(String(v));
  return Number.isFinite(n) ? n : def;
}

export function getUserIdFromToken(token) {
  if (!token) return null;
  const raw = token.startsWith("Bot ") ? token.slice(4).trim() : token.trim();
  const dot = raw.indexOf(".");
  if (dot <= 0) return null;
  try {
    const decoded = Buffer.from(raw.slice(0, dot), "base64").toString("utf8").trim();
    return /^\d+$/.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

export function maskToken(token) {
  if (!token) return "<unset>";
  if (token.length <= 10) return "***";
  return `${token.slice(0, 4)}...${token.slice(-4)}`;
}

export function loadConfig(envFile = path.join(DISCORD_DIR, ".env"), overrides = {}) {
  const fileEnv = parseEnvFile(envFile);
  const env = { ...fileEnv, ...process.env, ...overrides };

  const token = getStr(env, "DISCORD_TOKEN", "").trim();
  if (token.startsWith("Bot ")) {
    throw new Error("DISCORD_TOKEN has 'Bot ' prefix; user account mode expects a raw user token.");
  }

  const channels = getStr(env, "DISCORD_CHANNELS", "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^\d{15,22}$/.test(s));

  const triggerMode = getStr(env, "DISCORD_TRIGGER_MODE", "mention_or_reply").toLowerCase();
  if (!["mention_or_reply", "prefix", "all"].includes(triggerMode)) {
    throw new Error(`Invalid DISCORD_TRIGGER_MODE: ${triggerMode}`);
  }

  const llmBaseUrl = getStr(env, "LLM_BASE_URL", "http://127.0.0.1:18080").replace(/\/+$/, "");

  return {
    envFile,
    token,
    tokenUserId: getUserIdFromToken(token),
    channels,
    channelSet: new Set(channels),
    triggerMode,
    prefix: getStr(env, "DISCORD_PREFIX", "!ai"),
    allowBots: getBool(env, "DISCORD_ALLOW_BOTS", false),
    replyReference: getBool(env, "DISCORD_REPLY_REFERENCE", true),
    typing: getBool(env, "DISCORD_TYPING", false),
    discordApiBase: getStr(env, "DISCORD_API_BASE", "https://discord.com/api/v10").replace(/\/+$/, ""),
    discordGatewayUrl: getStr(
      env,
      "DISCORD_GATEWAY_URL",
      "wss://gateway.discord.gg/?v=10&encoding=json&compress=zlib-stream"
    ),
    llm: {
      baseUrl: llmBaseUrl,
      model: getStr(env, "LLM_MODEL", "qwen3.5-4b"),
      systemPrompt: getStr(
        env,
        "LLM_SYSTEM_PROMPT",
        "You are a concise, natural, helpful participant in a Discord chat. Reply directly without preamble or meta-commentary."
      ),
      maxTokens: getInt(env, "LLM_MAX_TOKENS", 160),
      temperature: getFloat(env, "LLM_TEMPERATURE", 0.7),
      topP: getFloat(env, "LLM_TOP_P", 0.8),
      topK: getInt(env, "LLM_TOP_K", 20),
      timeoutMs: getInt(env, "LLM_TIMEOUT_MS", 45000),
    },
    context: {
      maxMessages: Math.max(1, getInt(env, "CONTEXT_MAX_MESSAGES", 10)),
      maxChars: Math.max(512, getInt(env, "CONTEXT_MAX_CHARS", 6000)),
      seedLimit: Math.max(0, Math.min(50, getInt(env, "CONTEXT_SEED_LIMIT", 8))),
    },
    rate: {
      channelCooldownMs: Math.max(0, getInt(env, "COOLDOWN_CHANNEL_MS", 8000)),
      userCooldownMs: Math.max(0, getInt(env, "COOLDOWN_USER_MS", 5000)),
      maxQueueDepth: Math.max(1, getInt(env, "MAX_QUEUE_DEPTH", 4)),
    },
    thermal: {
      enabled: getBool(env, "THERMAL_GUARD_ENABLED", true),
      battMaxC: getFloat(env, "THERMAL_BATT_MAX_C", 39.0),
      skinMaxC: getFloat(env, "THERMAL_SKIN_MAX_C", 47.0),
      npuMaxC: getFloat(env, "THERMAL_NPU_MAX_C", 82.0),
      cooldownMs: Math.max(1000, getInt(env, "THERMAL_COOLDOWN_MS", 20000)),
    },
    dryRun: getBool(env, "DRY_RUN", false),
    logLevel: getStr(env, "LOG_LEVEL", "info").toLowerCase(),
  };
}
