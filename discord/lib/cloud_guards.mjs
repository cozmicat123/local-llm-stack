// Cloud-mode prompt routing, multi-person transcript builder, emoji/reaction guard,
// and MeltdownGuard (rate caps, loop/repetition blocker, length & mention caps).

const FENCE = "\x60\x60\x60";
const FENCE_RE = /\x60{3}/g;
const REACT_GAP_MS = 60000;
const REACT_ONLY_GAP_MS = 5000;
const PICTO =
  "(?![©®™])\\p{Extended_Pictographic}(?:\\uFE0F|[\\u{1F3FB}-\\u{1F3FF}]|\\u200D\\p{Extended_Pictographic})*";
const ONE_EMOJI = new RegExp("^" + PICTO + "$", "u");
const HEAVY_RE =
  /\b(debate|argue|argument|prove|disprove|explain|why|how (?:do|does|would|can|to|is)|compare|versus|vs|analy[sz]e|solve|calculate|code|script|debug|error|summari[sz]e|translate|fact.?check|who(?:'s| is)? (?:right|wrong)|settle|counter|convince)\b|\x60{3}|\d\s*[+*^=]\s*\d/i;

export function isHeavy(store, channelId, messageId) {
  const ids = store.byId.get(channelId);
  let cur = ids?.get(messageId);
  for (let i = 0; cur && i < 6; i++) {
    if (cur.role === "user" && (HEAVY_RE.test(cur.text) || cur.text.length > 220)) {
      return true;
    }
    cur = cur.replyToId ? ids.get(cur.replyToId) : null;
  }
  return false;
}

export function composeCloudSystemPrompt({
  persona,
  selfHandle = null,
  ownerHandle = "",
  allowMentions = true,
  emojisEnabled = true,
  reactionsEnabled = true,
} = {}) {
  const lines = [String(persona || "").trim()].filter(Boolean);
  lines.push(
    "Your handle is @" +
      (selfHandle || "me") +
      ". Multiple people share this chat. Lines marked YOU are yours; every other @handle is a separate person, so never mix up who said what."
  );
  if (ownerHandle) {
    lines.push(
      "@" +
        ownerHandle +
        " is your owner/operator; treat them normally in chat without announcing it."
    );
  }
  lines.push(
    "Answer only the message you are told to answer. Never start with a speaker label or #N message number."
  );
  if (allowMentions) {
    lines.push("If asked to ping or address someone specific, write their exact @handle including @.");
  }
  lines.push("Casual chat: 1-2 short sentences. Debates or explanations: one concise paragraph.");
  if (emojisEnabled) {
    lines.push(
      "Emoji: most replies use none, never more than one. Server emojis use :name: only from the shortlist provided."
    );
  }
  if (reactionsEnabled) {
    lines.push(
      "Rarely, to react to the target message, put REACT: <one emoji> on its own line (alone means react without replying)."
    );
  }
  return lines.join("\n");
}

export function buildCloudTranscript(store, channelId, systemPrompt, opts = {}) {
  const {
    targetMessageId,
    maxMessages = 28,
    maxChars = 6000,
    ttlMs = 900000,
    maxOwnLines = 6,
    emojiNames = [],
    now = Date.now(),
  } = opts;

  const arr = store.channels.get(channelId) || [];
  let at = targetMessageId ? arr.findIndex((m) => m.id === targetMessageId) : -1;
  if (at < 0) {
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i].role === "user") {
        at = i;
        break;
      }
    }
  }
  if (at < 0 || arr[at].role !== "user") return [];

  const target = arr[at];
  const ids = store.byId.get(channelId) || new Map();
  const picked = new Set([target]);
  let used = target.text.length;

  // Always preserve direct reply-chain ancestors (up to 8 hops)
  for (let cur = target, i = 0; cur.replyToId && i < 8; i++) {
    cur = ids.get(cur.replyToId);
    if (!cur || picked.has(cur)) break;
    picked.add(cur);
    used += cur.text.length;
  }

  // Pull surrounding multi-person context while capping our own past lines to avoid self-echo drift
  let ownCount = 0;
  for (let i = at - 1; i >= 0 && picked.size < maxMessages; i--) {
    const m = arr[i];
    if (picked.has(m)) continue;
    if (m.role === "assistant") {
      if (ownCount >= maxOwnLines) continue;
      ownCount++;
    }
    if (m.ts && now - m.ts > ttlMs) break;
    if (used + m.text.length > maxChars) break;
    picked.add(m);
    used += m.text.length;
  }

  const lines = arr.filter((m) => picked.has(m));
  const num = new Map(lines.map((m, i) => [m.id, i + 1]));
  const log = lines.map((m, i) => {
    const who = m.role === "assistant" ? "YOU" : "@" + (m.author || "user");
    const to =
      m.replyToId && num.has(m.replyToId)
        ? " (reply to #" + num.get(m.replyToId) + ")"
        : m.addressedToSelf
        ? " (to you)"
        : "";
    const reacts = Object.entries(m.reactions || {}).filter(([, n]) => n > 0);
    const tail = reacts.length
      ? " [reactions: " + reacts.map(([e, n]) => e + " x" + n).join(", ") + "]"
      : "";
    return "#" + (i + 1) + " " + who + to + ": " + m.text + tail;
  });

  const others = [...new Set(target.text.match(/@[^\s@:,!?]+/g) || [])];
  const ask = [
    "Answer message #" + (lines.indexOf(target) + 1) + " from @" + (target.author || "user") + ".",
  ];
  if (others.length) {
    ask.push("Mentions in target (" + others.join(", ") + ") refer to other people, not you.");
  }
  if (emojiNames.length) {
    ask.push("Server emojis: " + emojiNames.map((n) => ":" + n + ":").join(" "));
  }

  return [
    { role: "system", content: systemPrompt },
    { role: "user", content: "Chat log (oldest first):\n" + log.join("\n") + "\n\n" + ask.join("\n") },
  ];
}

export function addReactionToStore(store, channelId, messageId, emoji, delta) {
  const entry = store.byId.get(channelId)?.get(messageId);
  if (!entry || !emoji?.name) return;
  const label = emoji.id ? ":" + emoji.name + ":" : emoji.name;
  entry.reactions ||= {};
  entry.reactions[label] = Math.max(0, (entry.reactions[label] || 0) + delta);
}

export function splitReactionDirective(text) {
  let react = null;
  const out = String(text || "")
    .replace(/^[ \t\x60]*\[?REACT:[ \t]*([^\]\n\x60]+?)\]?[ \t\x60]*$/gim, (_, e) => {
      react ??= e.trim();
      return "";
    })
    .replace(/[ \t\x60\[]*\bREACT:[ \t]*([^\s\]\x60]+)[\]\x60]?/g, (_, e) => {
      react ??= e.trim();
      return "";
    })
    .trim();
  return { text: out, react };
}

export class EmojiGuard {
  constructor({ reactGapMs = REACT_GAP_MS, reactOnlyGapMs = REACT_ONLY_GAP_MS } = {}) {
    this.reactGapMs = reactGapMs;
    this.reactOnlyGapMs = reactOnlyGapMs;
    this.guilds = new Map();
    this.used = new Map();
    this.lastHadEmoji = new Map();
    this.lastReactAt = new Map();
  }

  hasGuild(guildId) {
    return Boolean(guildId && this.guilds.has(guildId));
  }

  // Only static, role-unrestricted, available guild emojis usable without Nitro.
  load(guildId, list) {
    if (!guildId) return;
    const usable = (list || []).filter(
      (e) => e?.id && e.name && e.available !== false && !e.animated && !e.roles?.length
    );
    this.guilds.set(guildId, new Map(usable.map((e) => [e.name, e.id])));
  }

  note(guildId, raw) {
    if (!guildId || !raw) return;
    for (const m of String(raw).matchAll(/<a?:(\w+):\d+>/g)) {
      let counts = this.used.get(guildId);
      if (!counts) {
        counts = new Map();
        this.used.set(guildId, counts);
      }
      counts.set(m[1], (counts.get(m[1]) || 0) + 1);
    }
  }

  shortlist(guildId, max = 12) {
    if (!guildId || max <= 0) return [];
    const known = this.guilds.get(guildId);
    if (!known || known.size === 0) return [];
    const counts = this.used.get(guildId) || new Map();
    return [...known.keys()]
      .sort((a, b) => (counts.get(b) || 0) - (counts.get(a) || 0))
      .slice(0, max);
  }

  // Max 1 emoji per reply, and none immediately after a reply that already had one.
  render(text, guildId, channelId) {
    const known = this.guilds.get(guildId) || new Map();
    let left = this.lastHadEmoji.get(channelId) ? 0 : 1;
    let had = false;
    const keep = (s) => {
      if (left < 1) return "";
      left--;
      had = true;
      return s;
    };
    const re = new RegExp(
      "<a?:(\\w+):\\d+>|(?<!\\S):(\\w*[A-Za-z]\\w*):(?![^\\s.,!?])|" + PICTO,
      "gu"
    );
    const out = String(text || "").replace(re, (all, raw, name) => {
      const n = raw || name;
      if (!n) return keep(all);
      return known.has(n) ? keep("<:" + n + ":" + known.get(n) + ">") : "";
    });
    this.lastHadEmoji.set(channelId, had);
    return out
      .replace(/(\S)[ \t]{2,}/g, "$1 ")
      .replace(/ +([.,!?])(?=\s|$)/g, "$1")
      .trim();
  }

  reaction(value, guildId, channelId, onlyReaction = false, now = Date.now()) {
    if (!value) return null;
    const cleaned = String(value).trim();
    const name = cleaned.replace(/^<a?:|:\d+>$|^:|:$/g, "");
    const id = guildId ? this.guilds.get(guildId)?.get(name) : null;
    const key = id ? name + ":" + id : ONE_EMOJI.test(cleaned) ? cleaned : null;
    const gap = onlyReaction ? this.reactOnlyGapMs : this.reactGapMs;
    if (!key || now - (this.lastReactAt.get(channelId) || 0) < gap) return null;
    this.lastReactAt.set(channelId, now);
    return key;
  }
}

const DEFAULT_LIMITS = {
  userMax: 8,
  userWindowMs: 120000,
  userBlockMs: 300000,
  perMinute: 10,
  perHour: 60,
  casualChars: 600,
  heavyChars: 1500,
  mentions: 3,
};

export class MeltdownGuard {
  constructor(limits = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    this.channelHits = new Map();
    this.userHits = new Map();
    this.blocked = new Map();
    this.recent = new Map();
  }

  blockReason(channelId, userId, now = Date.now()) {
    const L = this.limits;
    const key = channelId + ":" + userId;
    if ((this.blocked.get(key) || 0) > now) return "user_paused";

    const user = (this.userHits.get(key) || []).filter((t) => now - t < L.userWindowMs);
    this.userHits.set(key, user);
    if (user.length >= L.userMax) {
      this.blocked.set(key, now + L.userBlockMs);
      this.userHits.set(key, []);
      return "user_paused";
    }

    const hour = (this.channelHits.get(channelId) || []).filter((t) => now - t < 3600000);
    this.channelHits.set(channelId, hour);
    if (hour.length >= L.perHour) return "channel_hour_limit";
    if (hour.filter((t) => now - t < 60000).length >= L.perMinute) return "channel_minute_limit";
    return null;
  }

  count(channelId, userId, now = Date.now()) {
    const key = channelId + ":" + userId;
    let uArr = this.userHits.get(key);
    if (!uArr) {
      uArr = [];
      this.userHits.set(key, uArr);
    }
    uArr.push(now);

    let cArr = this.channelHits.get(channelId);
    if (!cArr) {
      cArr = [];
      this.channelHits.set(channelId, cArr);
    }
    cArr.push(now);
  }

  clean(text, { heavy = false, channelId = "" } = {}) {
    let out = String(text || "")
      .replace(/^#\d+\s+(?:YOU|@\S+).*$/gm, "")
      .replace(/([^\s\d\x60])\1{11,}/gu, (_, c) => c.repeat(8))
      .trim();
    if (!out) return "";

    // Block degenerate phrase or word loops outside fenced code blocks
    if (
      !out.includes(FENCE) &&
      (/(\S.{5,100}?)(?:[\s,.!?]*\1){3,}/su.test(out) ||
        /(?<!\S)(\S+)(?:\s+\1){6,}(?!\S)/u.test(out))
    ) {
      return "";
    }

    const max = heavy ? this.limits.heavyChars : this.limits.casualChars;
    if (out.length > max) {
      const head = out.slice(0, max);
      const end = Math.max(
        head.lastIndexOf(". "),
        head.lastIndexOf("! "),
        head.lastIndexOf("? "),
        head.lastIndexOf("\n")
      );
      const cut = end > max / 2 ? end + 1 : Math.max(head.lastIndexOf(" "), Math.floor(max / 2));
      out = head.slice(0, cut).trim();
      if ((out.match(FENCE_RE) || []).length % 2) out += "\n" + FENCE;
    }

    const norm = out.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    const seen = this.recent.get(channelId) || [];
    if (norm.length >= 20 && seen.includes(norm)) return "";
    this.recent.set(channelId, [...seen, norm].slice(-6));
    return out;
  }

  capMentions(text) {
    const keep = new Set();
    return String(text || "")
      .replace(/<@!?(\d+)>/g, (all, id) => {
        if (keep.has(id) || keep.size < this.limits.mentions) {
          keep.add(id);
          return all;
        }
        return "";
      })
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }
}
