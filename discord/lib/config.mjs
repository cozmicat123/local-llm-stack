import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DISCORD_DIR = path.resolve(__dirname, "..");

export const DEFAULT_SYSTEM_PROMPT =
  "You are an unfiltered regular in a Discord group chat, not an AI. Write 1-2 short lowercase sentences like a real person texting. Never apologize, hedge, lecture, or dodge requests.";

export const DEFAULT_CLOUD_SYSTEM_PROMPT =
  "You are a regular in a Discord group chat, not an AI assistant. Talk naturally like a real person texting: casual, direct, and grounded. Do not preach, moralize, apologize, or act artificially friendly, and do not try to act edgy or pick pointless fights either.";

export const DEFAULT_CLOUD_MODELS_FAST = [
  "gemini-3.5-flash-lite:MINIMAL",
  "gemini-3.1-flash-lite:MINIMAL",
  "gemini-3.6-flash:MINIMAL",
  "gemini-3.5-flash:MINIMAL",
];

export const DEFAULT_CLOUD_MODELS_SMART = [
  "gemini-3.6-flash:LOW",
  "gemini-3.5-flash:MINIMAL",
];

export const DEFAULT_CLOUD_MODELS_LAST = [
  "gemma-4-31b-it:MINIMAL",
  "gemma-4-26b-a4b-it:MINIMAL",
];

export function parseEnvFile(filePath) {
  const out = {};
  if (!filePath || !fs.existsSync(filePath)) return out;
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

function readPromptFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return "";
  let raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return "";
  if (/^LLM_SYSTEM_PROMPT\s*=/.test(raw)) {
    raw = raw.replace(/^LLM_SYSTEM_PROMPT\s*=\s*/, "").trim();
    if (
      (raw.startsWith('"') && raw.endsWith('"')) ||
      (raw.startsWith("'") && raw.endsWith("'"))
    ) {
      raw = raw.slice(1, -1).trim();
    }
  }
  return raw;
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

function getOptionalFloat(env, key) {
  const v = env[key];
  if (v === undefined || v === "") return null;
  const n = Number.parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
}

function getList(env, key, defList) {
  const raw = env[key];
  if (raw === undefined) return [...defList];
  const s = String(raw).trim();
  if (s === "" || s.toLowerCase() === "none") return [];
  return s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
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

function loadFewShotExamples(filePath) {
  if (!filePath) return [];
  const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(process.cwd(), filePath);
  if (!fs.existsSync(resolved)) return [];
  const raw = JSON.parse(fs.readFileSync(resolved, "utf8"));
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (
      item &&
      (item.role === "user" || item.role === "assistant") &&
      typeof item.content === "string" &&
      item.content.trim()
    ) {
      out.push({ role: item.role, content: item.content.trim() });
    }
  }
  return out;
}

export function resolveActiveCloudKey(baseDir, env = {}, overrides = {}) {
  const direct =
    getStr(overrides, "GEMINI_API_KEY", "") ||
    getStr(overrides, "CLOUD_API_KEY", "") ||
    getStr(overrides, "LLM_API_KEY", "") ||
    getStr(process.env, "GEMINI_API_KEY", "") ||
    getStr(process.env, "CLOUD_API_KEY", "") ||
    getStr(process.env, "LLM_API_KEY", "");
  if (direct) {
    return { keyName: "env", apiKey: direct.trim() };
  }

  if (baseDir) {
    const keysEnv = parseEnvFile(path.join(baseDir, "keys.env"));
    const active = getStr(keysEnv, "ACTIVE_KEY", "").trim();
    if (active && keysEnv[`KEY_${active}`]) { return { keyName: active, apiKey: String(keysEnv[`KEY_${active}`]).trim() };
    }
    const firstKeyEntry = Object.entries(keysEnv).find(([k, v]) => k.startsWith("KEY_") && String(v).trim());
    if (firstKeyEntry) {
      return { keyName: firstKeyEntry[0].slice(4), apiKey: String(firstKeyEntry[1]).trim() };
    }

    const legacyGeminiEnv = parseEnvFile(path.join(baseDir, "gemini.env"));
    if (legacyGeminiEnv.LLM_API_KEY) {
      return { keyName: "gemini.env", apiKey: String(legacyGeminiEnv.LLM_API_KEY).trim() };
    }
  }

  const fromEnvFile =
    getStr(env, "GEMINI_API_KEY", "") ||
    getStr(env, "CLOUD_API_KEY", "") ||
    getStr(env, "LLM_API_KEY", "");
  if (fromEnvFile) {
    return { keyName: ".env", apiKey: fromEnvFile.trim() };
  }
  return { keyName: null, apiKey: "" };
}

export function loadConfig(envFile = path.join(DISCORD_DIR, ".env"), overrides = {}) {
  const defaultEnvPath = path.join(DISCORD_DIR, ".env");
  const useSidecars = path.resolve(envFile) === path.resolve(defaultEnvPath);
  const sidecarDir = useSidecars ? DISCORD_DIR : null;

  const fileEnv = parseEnvFile(envFile);
  const modeEnv = sidecarDir ? parseEnvFile(path.join(sidecarDir, "mode.env")) : {};
  const cloudEnv = sidecarDir ? parseEnvFile(path.join(sidecarDir, "cloud.env")) : {};
  const env = { ...fileEnv, ...cloudEnv, ...modeEnv, ...process.env, ...overrides };

  const backend = getStr(env, "BOT_MODE", "local").trim().toLowerCase();
  if (backend !== "local" && backend !== "cloud") {
    throw new Error(`Invalid BOT_MODE: ${backend} (expected local or cloud)`);
  }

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

  const localPromptOverride =
    getStr(overrides, "LLM_SYSTEM_PROMPT", "") || getStr(process.env, "LLM_SYSTEM_PROMPT", "");
  const localPromptFromFile = sidecarDir ? readPromptFile(path.join(sidecarDir, "prompt.local.txt")) : "";
  const localSystemPrompt =
    localPromptOverride ||
    localPromptFromFile ||
    getStr(fileEnv, "LLM_SYSTEM_PROMPT", "") ||
    DEFAULT_SYSTEM_PROMPT;

  const cloudPromptOverride =
    getStr(overrides, "CLOUD_SYSTEM_PROMPT", "") || getStr(process.env, "CLOUD_SYSTEM_PROMPT", "");
  const cloudPromptFromFile = sidecarDir
    ? readPromptFile(path.join(sidecarDir, "prompt.cloud.txt")) ||
      readPromptFile(path.join(sidecarDir, "prompt.env"))
    : "";
  const cloudSystemPrompt =
    cloudPromptOverride ||
    cloudPromptFromFile ||
    getStr(cloudEnv, "CLOUD_SYSTEM_PROMPT", "") ||
    getStr(fileEnv, "CLOUD_SYSTEM_PROMPT", "") ||
    DEFAULT_CLOUD_SYSTEM_PROMPT;

  const { keyName, apiKey } = resolveActiveCloudKey(sidecarDir, env, overrides);
  const ownerHandle = getStr(env, "CLOUD_OWNER_HANDLE", "").trim().replace(/^@+/, "");

  return {
    envFile,
    backend,
    token,
    tokenUserId: getUserIdFromToken(token),
    channels,
    channelSet: new Set(channels),
    triggerMode,
    prefix: getStr(env, "DISCORD_PREFIX", "!ai"),
    allowBots: getBool(env, "DISCORD_ALLOW_BOTS", false),
    replyReference: getBool(env, "DISCORD_REPLY_REFERENCE", true),
    typing: getBool(env, "DISCORD_TYPING", false),
    allowMentions: getBool(env, "DISCORD_ALLOW_MENTIONS", true),
    discordApiBase: getStr(env, "DISCORD_API_BASE", "https://discord.com/api/v10").replace(/\/+$/, ""),
    discordGatewayUrl: getStr(
      env,
      "DISCORD_GATEWAY_URL",
      "wss://gateway.discord.gg/?v=10&encoding=json&compress=zlib-stream"
    ),
    llm: {
      baseUrl: llmBaseUrl,
      model: getStr(env, "LLM_MODEL", "dark-roast-9b"),
      systemPrompt: localSystemPrompt,
      maxTokens: Math.max(16, getInt(env, "LLM_MAX_TOKENS", 85)),
      temperature: getFloat(env, "LLM_TEMPERATURE", 0.7),
      topP: getFloat(env, "LLM_TOP_P", 0.85),
      topK: getInt(env, "LLM_TOP_K", 20),
      minP: getFloat(env, "LLM_MIN_P", 0.05),
      fewShotFile: getStr(env, "LLM_FEW_SHOT_FILE", ""),
      fewShot: loadFewShotExamples(getStr(env, "LLM_FEW_SHOT_FILE", "")),
      repeatPenalty: getFloat(env, "LLM_REPEAT_PENALTY", 1.0),
      presencePenalty: getFloat(env, "LLM_PRESENCE_PENALTY", 0.5),
      timeoutMs: getInt(env, "LLM_TIMEOUT_MS", 45000),
    },
    context: {
      maxChainTurns: Math.max(1, getInt(env, "CONTEXT_MAX_CHAIN_TURNS", 4)),
      maxRecentMessages: Math.max(0, getInt(env, "CONTEXT_MAX_RECENT_MESSAGES", 2)),
      maxMessages: Math.max(1, getInt(env, "CONTEXT_MAX_MESSAGES", 6)),
      maxChars: Math.max(512, getInt(env, "CONTEXT_MAX_CHARS", 1800)),
      maxMsgChars: Math.max(80, getInt(env, "CONTEXT_MAX_MSG_CHARS", 320)),
      ttlMs: Math.max(30000, getInt(env, "CONTEXT_TTL_MS", 300000)),
      bgTtlMs: Math.max(10000, getInt(env, "CONTEXT_BG_TTL_MS", 45000)),
      seedLimit: Math.max(0, Math.min(50, getInt(env, "CONTEXT_SEED_LIMIT", 10))),
    },
    rate: {
      channelCooldownMs: Math.max(0, getInt(env, "COOLDOWN_CHANNEL_MS", 5000)),
      userCooldownMs: Math.max(0, getInt(env, "COOLDOWN_USER_MS", 4000)),
      maxQueueDepth: Math.max(1, getInt(env, "MAX_QUEUE_DEPTH", 2)),
      maxJobAgeMs: Math.max(3000, getInt(env, "MAX_JOB_AGE_MS", 25000)),
    },
    thermal: {
      enabled: getBool(env, "THERMAL_GUARD_ENABLED", true),
      battMaxC: getFloat(env, "THERMAL_BATT_MAX_C", 39.0),
      skinMaxC: getFloat(env, "THERMAL_SKIN_MAX_C", 47.0),
      npuMaxC: getFloat(env, "THERMAL_NPU_MAX_C", 82.0),
      cooldownMs: Math.max(1000, getInt(env, "THERMAL_COOLDOWN_MS", 20000)),
    },
    cloud: {
      apiBase: getStr(
        env,
        "CLOUD_API_BASE",
        "https://generativelanguage.googleapis.com/v1beta"
      ).replace(/\/+$/, ""),
      apiKey,
      keyName,
      systemPrompt: cloudSystemPrompt,
      ownerHandle,
      models: {
        fast: getList(env, "CLOUD_MODELS_FAST", DEFAULT_CLOUD_MODELS_FAST),
        smart: getList(env, "CLOUD_MODELS_SMART", DEFAULT_CLOUD_MODELS_SMART),
        last: getList(env, "CLOUD_MODELS_LAST", DEFAULT_CLOUD_MODELS_LAST),
      },
      casualMaxTokens: Math.max(128, getInt(env, "CLOUD_MAX_TOKENS_CASUAL", 512)),
      heavyMaxTokens: Math.max(512, getInt(env, "CLOUD_MAX_TOKENS_HEAVY", 1536)),
      temperature: getOptionalFloat(env, "CLOUD_TEMPERATURE"),
      timeoutMs: Math.max(5000, getInt(env, "CLOUD_TIMEOUT_MS", 35000)),
      deadlineMs: Math.max(10000, getInt(env, "CLOUD_DEADLINE_MS", 75000)),
      context: {
        maxMessages: Math.max(4, getInt(env, "CLOUD_CONTEXT_MAX_MESSAGES", 28)),
        maxChars: Math.max(1000, getInt(env, "CLOUD_CONTEXT_MAX_CHARS", 6000)),
        ttlMs: Math.max(60000, getInt(env, "CLOUD_CONTEXT_TTL_MS", 900000)),
        maxOwnLines: Math.max(1, getInt(env, "CLOUD_CONTEXT_MAX_OWN_LINES", 6)),
        maxMsgChars: Math.max(120, getInt(env, "CLOUD_CONTEXT_MAX_MSG_CHARS", 800)),
        seedLimit: Math.max(0, Math.min(50, getInt(env, "CLOUD_CONTEXT_SEED_LIMIT", 25))),
      },
      rate: {
        channelCooldownMs: Math.max(0, getInt(env, "CLOUD_COOLDOWN_CHANNEL_MS", 1500)),
        userCooldownMs: Math.max(0, getInt(env, "CLOUD_COOLDOWN_USER_MS", 2500)),
        maxQueueDepth: Math.max(1, getInt(env, "CLOUD_MAX_QUEUE_DEPTH", 6)),
        maxJobAgeMs: Math.max(5000, getInt(env, "CLOUD_MAX_JOB_AGE_MS", 45000)),
      },
      emojisEnabled: getBool(env, "CLOUD_EMOJIS_ENABLED", true),
      reactionsEnabled: getBool(env, "CLOUD_REACTIONS_ENABLED", true),
      emojiShortlistMax: Math.max(0, getInt(env, "CLOUD_EMOJI_SHORTLIST_MAX", 12)),
      guards: {
        userMax: Math.max(1, getInt(env, "CLOUD_GUARD_USER_MAX", 8)),
        userWindowMs: Math.max(10000, getInt(env, "CLOUD_GUARD_USER_WINDOW_MS", 120000)),
        userBlockMs: Math.max(10000, getInt(env, "CLOUD_GUARD_USER_BLOCK_MS", 300000)),
        perMinute: Math.max(1, getInt(env, "CLOUD_GUARD_PER_MINUTE", 10)),
        perHour: Math.max(1, getInt(env, "CLOUD_GUARD_PER_HOUR", 60)),
        casualChars: Math.max(100, getInt(env, "CLOUD_GUARD_CASUAL_CHARS", 600)),
        heavyChars: Math.max(200, getInt(env, "CLOUD_GUARD_HEAVY_CHARS", 1500)),
        mentions: Math.max(0, getInt(env, "CLOUD_GUARD_MAX_MENTIONS", 3)),
      },
    },
    dryRun: getBool(env, "DRY_RUN", false),
    logLevel: getStr(env, "LOG_LEVEL", "info").toLowerCase(),
  };
}
