// Rolling per-channel context window with strict turn alternation, Unicode-safe mentions,
// contextual guild emoji selection, reaction parsing, and output sanitization.

function isRealName(s) {
  return Boolean(s && s !== "null" && String(s).trim().length > 0);
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function truncateText(text, maxChars) {
  const s = String(text || "").trim();
  if (!maxChars || s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function resolveAuthorName(msg) {
  const nick = msg?.member?.nick;
  if (isRealName(nick)) return nick.trim();
  const globalName = msg?.author?.global_name;
  if (isRealName(globalName)) return globalName.trim();
  const username = msg?.author?.username;
  if (isRealName(username)) return username.trim();
  return "user";
}

export function extractCustomEmojiNames(rawContent) {
  const found = [];
  const seen = new Set();
  const re = /<a?:([A-Za-z0-9_]{2,32}):\d+>|:([A-Za-z0-9_]{2,32}):/g;
  let m;
  while ((m = re.exec(String(rawContent || ""))) !== null) {
    const name = (m[1] || m[2] || "").toLowerCase();
    if (name && !seen.has(name)) {
      seen.add(name);
      found.push(name);
    }
  }
  return found;
}

export function normalizeDiscordText(rawContent, msg, selfUserId, { participants = null, maxChars = 350 } = {}) {
  let text = String(rawContent || "").trim();
  if (!text) return "";

  const mentionMap = new Map();
  if (participants) {
    for (const u of participants.values()) {
      if (u?.id && u?.displayName) mentionMap.set(u.id, u.displayName);
    }
  }
  if (Array.isArray(msg?.mentions)) {
    for (const u of msg.mentions) {
      if (!u?.id) continue;
      const name =
        (isRealName(u?.member?.nick) && u.member.nick.trim()) ||
        (isRealName(u?.global_name) && u.global_name.trim()) ||
        (isRealName(u?.username) && u.username.trim()) ||
        u.id;
      mentionMap.set(u.id, name);
    }
  }

  text = text.replace(/<@!?(\d+)>/g, (_, id) => {
    if (selfUserId && id === selfUserId) return "";
    const name = mentionMap.get(id);
    return name ? `@${name}` : "@user";
  });

  text = text.replace(/<a?:([A-Za-z0-9_]+):\d+>/g, ":$1:");
  text = text.replace(/https?:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/\S+/gi, "[media]");
  text = text.replace(/\s+/g, " ").trim();
  return truncateText(text, maxChars);
}

export function stripEchoedSpeakerPrefix(text, { authorNames = [], selfNames = [] } = {}) {
  let out = String(text || "").trim();
  if (!out) return "";

  // Strip bracketed speaker tags copied from chat history, e.g. "[vicezedo] ..." or "[vicezedo -> Bob] ..."
  out = out.replace(/^\([^)\r\n]{1,48}\)\s*/, "");
  out = out.replace(/^\[[^\]\r\n]{1,48}\]\s*/, "");

  // Strip leading "@name:" / "name:" for the replied-to author or self
  const names = [...new Set([...authorNames, ...selfNames].filter(isRealName).map((n) => n.trim()))];
  names.sort((a, b) => b.length - a.length);
  for (const name of names) {
    const esc = escapeRegExp(name);
    out = out.replace(new RegExp(`^(?:-\\s*)?@?${esc}\\s*:\\s*`, "iu"), "");
  }
  return out.trim();
}

export function resolveOutgoingMentions(text, participants, { skipUserId = null } = {}) {
  if (!text) return "";
  let out = String(text);

  // Neutralize accidental mass-ping tokens and role mentions
  out = out.replace(/@(everyone|here)\b/gi, "@\u200b$1");
  out = out.replace(/<@&\d+>/g, "");

  if (!participants || participants.size === 0) return out.trim();

  const exactAliases = new Map(); // lower -> { name, id }
  const compactAliases = new Map(); // lower -> { name, id }
  const skipNames = [];

  for (const user of participants.values()) {
    if (!user?.id) continue;
    const names = new Set(
      [user.nick, user.globalName, user.username, user.displayName]
        .filter(isRealName)
        .map((n) => n.trim())
    );
    for (const name of names) {
      const low = name.toLowerCase();
      if (low === "everyone" || low === "here" || name.length < 2) continue;
      const compact = /\s/.test(name) ? name.replace(/\s+/g, "") : null;
      if (skipUserId && user.id === skipUserId) {
        skipNames.push(name);
        if (compact && compact.length >= 4) skipNames.push(compact);
      } else {
        exactAliases.set(low, { name, id: user.id });
        if (compact && compact.length >= 4) {
          const clow = compact.toLowerCase();
          if (clow !== "everyone" && clow !== "here" && !compactAliases.has(clow)) {
            compactAliases.set(clow, { name: compact, id: user.id });
          }
        }
      }
    }
  }

  const aliasPairs = [...exactAliases.values()];
  for (const [clow, pair] of compactAliases.entries()) {
    if (!exactAliases.has(clow)) aliasPairs.push(pair);
  }

  // Strip redundant leading mention of the user we are already replying to
  if (skipUserId) {
    out = out.replace(new RegExp(`^<@!?${escapeRegExp(skipUserId)}>\\s*[:,\\-]?\\s*`), "");
    skipNames.sort((a, b) => b.length - a.length);
    for (const name of skipNames) {
      const esc = escapeRegExp(name);
      out = out.replace(new RegExp(`^@${esc}(?![\\p{L}\\p{N}_])\\s*[:,\\-]?\\s*`, "iu"), "");
      // Convert any mid-sentence @repliedUser to plain name so we don't double-ping
      out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}_<])@${esc}(?![\\p{L}\\p{N}_])`, "giu"), name);
    }
  }

  if (aliasPairs.length > 0) {
    aliasPairs.sort((a, b) => b.name.length - a.name.length);
    for (const { name, id } of aliasPairs) {
      const re = new RegExp(
        `(?<![\\p{L}\\p{N}_<])@${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`,
        "giu"
      );
      out = out.replace(re, `<@${id}>`);
    }
  }

  return out.replace(/[ \t]{2,}/g, " ").trim();
}

export function resolveOutgoingEmojis(text, emojiMap, { maxCustomEmojis = 2 } = {}) {
  if (!text) return "";
  let used = 0;

  return String(text)
    .replace(
      /<a?:([A-Za-z0-9_]+):(\d+)>|(?<![A-Za-z0-9_<]):([A-Za-z0-9_]{2,32}):(?![A-Za-z0-9_>])/g,
      (full, tagName, tagId, colonName) => {
        if (tagName && tagId) {
          // Only allow valid guild emoji tags, capped to maxCustomEmojis
          if (emojiMap && emojiMap.has(tagName.toLowerCase())) {
            const entry = emojiMap.get(tagName.toLowerCase());
            if (entry.id === tagId) {
              if (used >= maxCustomEmojis) return "";
              used++;
              return entry.animated ? `<a:${entry.name}:${entry.id}>` : `<:${entry.name}:${entry.id}>`;
            }
          }
          return "";
        }
        if (!colonName || !emojiMap) return full;
        const entry = emojiMap.get(colonName.toLowerCase());
        if (!entry) return full;
        if (used >= maxCustomEmojis) return "";
        used++;
        return entry.animated ? `<a:${entry.name}:${entry.id}>` : `<:${entry.name}:${entry.id}>`;
      }
    )
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function selectRelevantEmojis({
  emojiMap,
  recentEmojiNames = [],
  triggerText = "",
  favoriteEmojis = [],
  maxCount = 6,
}) {
  if (!emojiMap || emojiMap.size === 0 || maxCount <= 0) return [];
  const chosen = [];
  const seen = new Set();

  const tryAdd = (name) => {
    if (chosen.length >= maxCount) return;
    const entry = emojiMap.get(String(name || "").toLowerCase());
    if (!entry || seen.has(entry.name.toLowerCase())) return;
    seen.add(entry.name.toLowerCase());
    chosen.push(entry);
  };

  // 1. Emojis already used in recent channel messages
  for (const name of recentEmojiNames) tryAdd(name);

  // 2. Emojis whose name overlaps words in the triggering message (>=3 chars)
  const words = new Set(
    String(triggerText || "")
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((w) => w.length >= 3)
  );
  if (words.size > 0 && chosen.length < maxCount) {
    for (const [lowName, entry] of emojiMap.entries()) {
      if (chosen.length >= maxCount) break;
      if (words.has(lowName)) {
        tryAdd(entry.name);
        continue;
      }
      const parts = lowName.split("_").filter((p) => p.length >= 3);
      if (parts.some((p) => words.has(p))) {
        tryAdd(entry.name);
      }
    }
  }

  // 3. Owner-curated favorites from DISCORD_FAVORITE_EMOJIS
  for (const fav of favoriteEmojis) tryAdd(fav);

  return chosen;
}

export function resolveReactionToken(rawToken, emojiMap) {
  const token = String(rawToken || "").trim();
  if (!token) return null;

  const tagMatch = token.match(/^<a?:([A-Za-z0-9_]{1,32}):(\d{15,22})>$/);
  if (tagMatch) {
    const entry = emojiMap?.get(tagMatch[1].toLowerCase());
    return entry ? `${entry.name}:${entry.id}` : null;
  }

  const rawCustom = token.match(/^([A-Za-z0-9_]{1,32}):(\d{15,22})$/);
  if (rawCustom) {
    const entry = emojiMap?.get(rawCustom[1].toLowerCase());
    return entry ? `${entry.name}:${entry.id}` : null;
  }

  const colonMatch = token.match(/^:([A-Za-z0-9_]{1,32}):$/);
  const lookupName = colonMatch ? colonMatch[1] : /^[A-Za-z0-9_]{2,32}$/.test(token) ? token : null;
  if (lookupName) {
    const entry = emojiMap?.get(lookupName.toLowerCase());
    return entry ? `${entry.name}:${entry.id}` : null;
  }

  if (
    !/\s/.test(token) &&
    token.length <= 24 &&
    /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]/u.test(token)
  ) {
    return token;
  }
  return null;
}

export function parseModelActions(rawText, emojiMap, { allowReactions = true, maxReactions = 1 } = {}) {
  const reactions = [];
  const seen = new Set();
  const collect = (_, inner) => {
    if (!allowReactions || reactions.length >= maxReactions) return "";
    const parts = String(inner)
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const part of parts) {
      if (reactions.length >= maxReactions) break;
      const resolved = resolveReactionToken(part, emojiMap);
      if (resolved && !seen.has(resolved)) {
        seen.add(resolved);
        reactions.push(resolved);
      }
    }
    return "";
  };
  const text = String(rawText || "")
    .replace(/<<react\s*:\s*([^>\r\n]+?)>>?/gi, collect)
    .replace(/\[react\s*:\s*([^\]\r\n]+?)\]/gi, collect)
    .replace(/<<react[^\r\n]*$/gi, "")
    .replace(/\[react[^\]]*$/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { text, reactions };
}

const REFUSAL_PATTERNS = [
  /\b(?:i\s+cannot|i\s+can't|i\s+am\s+unable\s+to|i'm\s+unable\s+to)\s+(?:fulfill|assist\s+with|help\s+with|provide|generate|comply\s+with|respond\s+to)\b/i,
  /\bi(?:'m|\s+am)\s+sorry,?\s+but\s+i\s+(?:can't|cannot|won't|am\s+not\s+able\s+to)\b/i,
  /\bas\s+an\s+ai(?:\s+language\s+model)?,?\s+i\s+(?:cannot|can't|don't|do\s+not|am\s+not\s+able)\b/i,
  /\bagainst\s+my\s+(?:programming|guidelines|ethical\s+guidelines|safety\s+guidelines|policies)\b/i,
  /\bi\s+must\s+(?:decline|refuse)\s+(?:to|that)\b/i,
];

export function detectRefusal(text) {
  const s = String(text || "").trim();
  if (!s) return { refused: false, pattern: null };
  for (const re of REFUSAL_PATTERNS) {
    if (re.test(s)) return { refused: true, pattern: re.source };
  }
  return { refused: false, pattern: null };
}

export class ChannelContextStore {
  constructor({ maxMessages = 8, maxChars = 2400, ttlMs = 600000, bgTtlMs = 90000 } = {}) {
    this.maxMessages = maxMessages;
    this.maxChars = maxChars;
    this.ttlMs = ttlMs;
    this.bgTtlMs = bgTtlMs;
    this.channels = new Map();
    this.participants = new Map();
    this.recentEmojis = new Map();
  }

  _bucket(channelId) {
    let arr = this.channels.get(channelId);
    if (!arr) {
      arr = [];
      this.channels.set(channelId, arr);
    }
    return arr;
  }

  _userBucket(channelId) {
    let map = this.participants.get(channelId);
    if (!map) {
      map = new Map();
      this.participants.set(channelId, map);
    }
    return map;
  }

  rememberEmojis(channelId, names) {
    if (!names || names.length === 0) return;
    let list = this.recentEmojis.get(channelId);
    if (!list) {
      list = [];
      this.recentEmojis.set(channelId, list);
    }
    for (const n of names) {
      const low = String(n || "").toLowerCase();
      if (!low) continue;
      const idx = list.indexOf(low);
      if (idx >= 0) list.splice(idx, 1);
      list.unshift(low);
    }
    if (list.length > 12) list.length = 12;
  }

  getRecentEmojis(channelId) {
    return this.recentEmojis.get(channelId) || [];
  }

  rememberUser(channelId, userObj, memberObj = null, selfUserId = null) {
    const id = userObj?.id;
    if (!id || (selfUserId && id === selfUserId)) return;
    const map = this._userBucket(channelId);
    const prev = map.get(id) || { id };
    const nick = isRealName(memberObj?.nick) ? memberObj.nick.trim() : prev.nick || null;
    const globalName = isRealName(userObj?.global_name)
      ? userObj.global_name.trim()
      : prev.globalName || null;
    const username = isRealName(userObj?.username)
      ? userObj.username.trim()
      : prev.username || null;
    const displayName = nick || globalName || username || id;
    map.delete(id);
    map.set(id, { id, username, globalName, nick, displayName });
    while (map.size > 40) {
      const oldest = map.keys().next().value;
      if (!oldest) break;
      map.delete(oldest);
    }
  }

  rememberMessageUsers(channelId, msg, selfUserId = null) {
    if (!msg) return;
    if (msg.author) this.rememberUser(channelId, msg.author, msg.member, selfUserId);
    if (Array.isArray(msg.mentions)) {
      for (const u of msg.mentions) {
        this.rememberUser(channelId, u, u?.member || null, selfUserId);
      }
    }
    if (msg.referenced_message?.author) {
      this.rememberUser(
        channelId,
        msg.referenced_message.author,
        msg.referenced_message.member || null,
        selfUserId
      );
    }
  }

  getParticipants(channelId) {
    return this.participants.get(channelId) || new Map();
  }

  getUserAliases(channelId, userId) {
    const u = this.participants.get(channelId)?.get(userId);
    if (!u) return [];
    return [u.nick, u.globalName, u.username, u.displayName].filter(isRealName);
  }

  getMentionableUsers(channelId, { excludeIds = [], limit = 8 } = {}) {
    const map = this.participants.get(channelId);
    if (!map || map.size === 0) return [];
    const skip = new Set(excludeIds.filter(Boolean));
    const list = [];
    for (const u of [...map.values()].reverse()) {
      if (!u?.id || skip.has(u.id)) continue;
      if (!isRealName(u.displayName)) continue;
      list.push(u.displayName);
      if (list.length >= limit) break;
    }
    return list;
  }

  record(channelId, { id, role, author, text, ts = null }) {
    if (!text) return;
    const stamp = Number.isFinite(ts) ? ts : Date.now();
    const arr = this._bucket(channelId);
    if (id) {
      const existing = arr.find((m) => m.id === id);
      if (existing) {
        existing.text = text;
        if (author) existing.author = author;
        return;
      }
    }
    arr.push({ id: id || null, role, author: author || null, text, ts: stamp });
    while (arr.length > this.maxMessages * 3) arr.shift();
  }

  delete(channelId, messageId) {
    const arr = this.channels.get(channelId);
    if (!arr || !messageId) return;
    const idx = arr.findIndex((m) => m.id === messageId);
    if (idx >= 0) arr.splice(idx, 1);
  }

  buildPromptMessages(channelId, systemPrompt, { targetMessageId = null } = {}) {
    let arr = this.channels.get(channelId) || [];

    if (targetMessageId) {
      const targetIdx = arr.findIndex((m) => m.id === targetMessageId);
      if (targetIdx >= 0) {
        arr = arr.slice(0, targetIdx + 1);
      }
    }

    const now = Date.now();
    const fresh = arr.filter((m) => m.id === targetMessageId || !m.ts || now - m.ts <= this.ttlMs);
    const recent = fresh.slice(-this.maxMessages);
    while (recent.length > 0 && recent[recent.length - 1].role === "assistant") {
      recent.pop();
    }
    if (recent.length === 0) return [];

    // Trim from oldest to fit maxChars budget
    const kept = [];
    let usedChars = systemPrompt.length;
    for (let i = recent.length - 1; i >= 0; i--) {
      const m = recent[i];
      const estLen = (m.author ? m.author.length + 4 : 0) + m.text.length + 2;
      if (kept.length > 0 && usedChars + estLen > this.maxChars) break;
      kept.push(m);
      usedChars += estLen;
    }
    kept.reverse();

    while (kept.length > 1 && kept[0].role === "assistant") {
      kept.shift();
    }

    const groups = [];
    for (const item of kept) {
      const prev = groups[groups.length - 1];
      if (prev && prev.role === item.role) {
        prev.items.push(item);
      } else {
        groups.push({ role: item.role, items: [item] });
      }
    }

    if (groups.length === 0 || groups[groups.length - 1].role !== "user") {
      return [];
    }

    const out = [{ role: "system", content: systemPrompt }];
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      const isLast = gi === groups.length - 1;
      if (g.role === "assistant") {
        out.push({
          role: "assistant",
          content: g.items.map((x) => x.text).join("\n"),
        });
      } else if (!isLast) {
        out.push({
          role: "user",
          content: g.items.map((x) => `- ${x.author || "user"}: ${x.text}`).join("\n"),
        });
      } else {
        const target = g.items[g.items.length - 1];
        const bg = g.items.slice(0, -1).filter((x) => !x.ts || now - x.ts <= this.bgTtlMs);
        const targetAuthor = target.author || "user";
        if (bg.length > 0) {
          const bgLines = bg.map((x) => `- ${x.author || "user"}: ${x.text}`).join("\n");
          out.push({
            role: "user",
            content:
              `Recent channel messages (background only — ignore unless directly relevant):\n${bgLines}\n\n` +
              `Reply ONLY to this message from ${targetAuthor}:\n${target.text}`,
          });
        } else {
          out.push({
            role: "user",
            content: `Reply ONLY to this message from ${targetAuthor}:\n${target.text}`,
          });
        }
      }
    }
    return out;
  }
}
