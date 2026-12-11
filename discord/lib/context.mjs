// Reply-chain-first per-channel context store with strict turn alternation,
// clean @username prompt handles, and Unicode/space-tolerant outgoing mention resolution.

const MAX_STORED_PER_CHANNEL = 64;
const MAX_PARTICIPANTS_PER_CHANNEL = 60;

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

function toCleanHandle(userObj, memberObj = null) {
  if (isRealName(userObj?.username)) return userObj.username.trim();
  if (isRealName(userObj?.global_name)) return userObj.global_name.trim().replace(/\s+/g, "_");
  if (isRealName(memberObj?.nick)) return memberObj.nick.trim().replace(/\s+/g, "_");
  return userObj?.id ? String(userObj.id) : "user";
}

export function resolveAuthorHandle(msg) {
  return toCleanHandle(msg?.author, msg?.member);
}

export function normalizeDiscordText(rawContent, msg, selfUserId, { participants = null, maxChars = 320 } = {}) {
  let text = String(rawContent || "").trim();
  if (!text) return "";

  const mentionMap = new Map();
  if (participants) {
    for (const u of participants.values()) {
      if (u?.id && u?.handle) mentionMap.set(u.id, u.handle);
    }
  }
  if (Array.isArray(msg?.mentions)) {
    for (const u of msg.mentions) {
      if (!u?.id) continue;
      mentionMap.set(u.id, toCleanHandle(u, u?.member || null));
    }
  }

  text = text.replace(/<@!?(\d+)>/g, (_, id) => {
    if (selfUserId && id === selfUserId) return "";
    const handle = mentionMap.get(id);
    return handle ? `@${handle}` : "@user";
  });

  // Drop custom guild emoji markup so the 4B model never echoes opaque :emoji: tokens
  text = text.replace(/<a?:[A-Za-z0-9_]+:\d+>/g, "");
  text = text.replace(/https?:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/\S+/gi, "[media]");
  text = text.replace(/\s+/g, " ").trim();
  return truncateText(text, maxChars);
}

export function stripEchoedSpeakerPrefix(text, { authorNames = [], selfNames = [] } = {}) {
  let out = String(text || "").trim();
  if (!out) return "";

  out = out.replace(/^\([^)\r\n]{1,48}\)\s*/, "");
  out = out.replace(/^\[[^\]\r\n]{1,48}\]\s*/, "");

  const names = [...new Set([...authorNames, ...selfNames].filter(isRealName).map((n) => n.trim()))];
  names.sort((a, b) => b.length - a.length);
  for (const name of names) {
    const esc = escapeRegExp(name);
    out = out.replace(new RegExp(`^(?:-\\s*)?(?:@[ \\t]*)?${esc}(?:\\s*\\(replying to [^)]+\\))?\\s*:\\s*`, "iu"), "");
  }
  return out.trim();
}

export function resolveOutgoingMentions(text, participants, { skipUserId = null } = {}) {
  if (!text) return "";
  let out = String(text);

  // Neutralize mass-ping tokens and strip role pings
  out = out.replace(/@(everyone|here)\b/gi, "@\u200b$1");
  out = out.replace(/<@&\d+>/g, "");

  if (!participants || participants.size === 0) return out.trim();

  const tier1 = new Map(); // handle / username
  const tier2 = new Map(); // nick / globalName
  const tier3 = new Map(); // compact (whitespace-removed) aliases
  const skipNames = new Set();
  let skipFallbackName = null;

  const addAlias = (map, name, id) => {
    const low = name.toLowerCase();
    if (low === "everyone" || low === "here" || name.length < 2) return;
    if (!map.has(low)) map.set(low, { name, id });
  };

  // Iterate most-recently-seen participants first so newer speakers win collisions
  const orderedUsers = [...participants.values()].reverse();
  for (const user of orderedUsers) {
    if (!user?.id) continue;
    const primary = [user.handle, user.username].filter(isRealName).map((n) => n.trim());
    const secondary = [user.nick, user.globalName].filter(isRealName).map((n) => n.trim());

    if (skipUserId && user.id === skipUserId) {
      skipFallbackName = user.handle || user.username || user.nick || user.globalName || null;
      for (const n of [...primary, ...secondary]) {
        if (n.length < 2) continue;
        skipNames.add(n);
        if (/\s/.test(n)) {
          const compact = n.replace(/\s+/g, "");
          if (compact.length >= 3) skipNames.add(compact);
        }
      }
      continue;
    }

    for (const n of primary) addAlias(tier1, n, user.id);
    for (const n of secondary) {
      addAlias(tier2, n, user.id);
      if (/\s/.test(n)) {
        const compact = n.replace(/\s+/g, "");
        if (compact.length >= 3) addAlias(tier3, compact, user.id);
      }
    }
  }

  const mergedAliases = new Map();
  for (const tier of [tier1, tier2, tier3]) {
    for (const [low, entry] of tier.entries()) {
      if (!mergedAliases.has(low)) mergedAliases.set(low, entry);
    }
  }

  // Suppress redundant ping of the replied-to user (tolerant of accidental space after @)
  if (skipUserId) {
    out = out.replace(new RegExp(`^<@!?${escapeRegExp(skipUserId)}>\\s*[:,\\-]?\\s*`), "");
    if (skipFallbackName) {
      out = out.replace(new RegExp(`<@!?${escapeRegExp(skipUserId)}>`, "g"), skipFallbackName);
    }
    const sortedSkip = [...skipNames].sort((a, b) => b.length - a.length);
    for (const name of sortedSkip) {
      const esc = escapeRegExp(name);
      out = out.replace(new RegExp(`^@[ \\t]*${esc}(?![\\p{L}\\p{N}_])\\s*[:,\\-]?\\s*`, "iu"), "");
      out = out.replace(
        new RegExp(`(?<![\\p{L}\\p{N}_<])@[ \\t]*${esc}(?![\\p{L}\\p{N}_])`, "giu"),
        name
      );
    }
  }

  const aliasPairs = [...mergedAliases.values()].sort((a, b) => b.name.length - a.name.length);
  for (const { name, id } of aliasPairs) {
    const re = new RegExp(
      `(?<![\\p{L}\\p{N}_<])@[ \\t]*${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`,
      "giu"
    );
    out = out.replace(re, `<@${id}>`);
  }

  return out.replace(/[ \t]{2,}/g, " ").trim();
}

export class ChannelContextStore {
  constructor({
    maxChainTurns = 6,
    maxRecentMessages = 4,
    maxMessages = 8,
    maxChars = 2200,
    ttlMs = 600000,
    bgTtlMs = 90000,
  } = {}) {
    this.maxChainTurns = maxChainTurns;
    this.maxRecentMessages = maxRecentMessages;
    this.maxMessages = maxMessages;
    this.maxChars = maxChars;
    this.ttlMs = ttlMs;
    this.bgTtlMs = bgTtlMs;
    this.channels = new Map();
    this.byId = new Map();
    this.participants = new Map();
  }

  _bucket(channelId) {
    let arr = this.channels.get(channelId);
    if (!arr) {
      arr = [];
      this.channels.set(channelId, arr);
    }
    return arr;
  }

  _idMap(channelId) {
    let map = this.byId.get(channelId);
    if (!map) {
      map = new Map();
      this.byId.set(channelId, map);
    }
    return map;
  }

  _userBucket(channelId) {
    let map = this.participants.get(channelId);
    if (!map) {
      map = new Map();
      this.participants.set(channelId, map);
    }
    return map;
  }

  hasMessage(channelId, messageId) {
    return Boolean(messageId && this.byId.get(channelId)?.has(messageId));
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
    const handle =
      username ||
      (globalName ? globalName.replace(/\s+/g, "_") : null) ||
      (nick ? nick.replace(/\s+/g, "_") : null) ||
      id;
    map.delete(id);
    map.set(id, { id, username, globalName, nick, handle });
    while (map.size > MAX_PARTICIPANTS_PER_CHANNEL) {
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
    return [u.handle, u.username, u.nick, u.globalName].filter(isRealName);
  }

  record(channelId, { id = null, role, author = null, text, replyToId = null, ts = null }) {
    if (!text) return;
    const stamp = Number.isFinite(ts) ? ts : Date.now();
    const arr = this._bucket(channelId);
    const idMap = this._idMap(channelId);

    if (id && idMap.has(id)) {
      const existing = idMap.get(id);
      existing.text = text;
      if (author) existing.author = author;
      if (replyToId && !existing.replyToId) existing.replyToId = replyToId;
      return;
    }

    const entry = {
      id: id || null,
      role,
      author: author || null,
      text,
      replyToId: replyToId || null,
      ts: stamp,
    };
    arr.push(entry);
    if (entry.id) idMap.set(entry.id, entry);

    while (arr.length > MAX_STORED_PER_CHANNEL) {
      const dropped = arr.shift();
      if (dropped?.id && idMap.get(dropped.id) === dropped) {
        idMap.delete(dropped.id);
      }
    }
  }

  delete(channelId, messageId) {
    const arr = this.channels.get(channelId);
    if (!arr || !messageId) return;
    const idx = arr.findIndex((m) => m.id === messageId);
    if (idx >= 0) arr.splice(idx, 1);
    this.byId.get(channelId)?.delete(messageId);
  }

  _formatEntry(m, idMap) {
    if (m.role === "assistant") return m.text;
    const handle = m.author || "user";
    if (m.replyToId) {
      const parent = idMap.get(m.replyToId);
      if (parent && parent.role === "user" && parent.author && parent.author !== handle) {
        return `@${handle} (replying to @${parent.author}): ${m.text}`;
      }
    }
    return `@${handle}: ${m.text}`;
  }

  buildPromptMessages(channelId, systemPrompt, { targetMessageId = null, now = Date.now() } = {}) {
    const arr = this.channels.get(channelId) || [];
    if (arr.length === 0) return [];
    const idMap = this._idMap(channelId);

    let targetIdx = -1;
    if (targetMessageId) {
      targetIdx = arr.findIndex((m) => m.id === targetMessageId);
    }
    if (targetIdx < 0) {
      for (let i = arr.length - 1; i >= 0; i--) {
        if (arr[i].role === "user") {
          targetIdx = i;
          break;
        }
      }
    }
    if (targetIdx < 0 || arr[targetIdx].role !== "user") return [];

    const target = arr[targetIdx];
    const estLen = (m) => this._formatEntry(m, idMap).length + 2;

    // 1. Pull direct reply-chain ancestors first (up to maxChainTurns total, within ttlMs)
    const chain = [target];
    const chainIds = new Set(target.id ? [target.id] : []);
    let usedChars = systemPrompt.length + estLen(target);
    let cur = target;

    while (cur.replyToId && chain.length < this.maxChainTurns) {
      if (chainIds.has(cur.replyToId)) break;
      const parent = idMap.get(cur.replyToId);
      if (!parent) break;
      if (chain.length >= 2 && parent.ts && now - parent.ts > this.ttlMs) break;
      const len = estLen(parent);
      if (usedChars + len > this.maxChars) break;
      chain.push(parent);
      if (parent.id) chainIds.add(parent.id);
      usedChars += len;
      cur = parent;
    }
    chain.reverse();

    // 2. Pull at most maxRecentMessages very recent non-chain messages (within bgTtlMs)
    const remainingSlots = Math.max(0, this.maxMessages - chain.length);
    const recentLimit = Math.min(this.maxRecentMessages, remainingSlots);
    const recent = [];
    if (recentLimit > 0) {
      for (let i = targetIdx - 1; i >= 0 && recent.length < recentLimit; i--) {
        const m = arr[i];
        if (m.id && chainIds.has(m.id)) continue;
        if (m.ts && now - m.ts > this.bgTtlMs) break;
        const len = estLen(m);
        if (usedChars + len > this.maxChars) break;
        recent.push(m);
        usedChars += len;
      }
      recent.reverse();
    }

    // Keep multi-turn reply chain contiguous at the end so busy-channel chatter never splits it
    const ordered = [...recent, ...chain];

    while (ordered.length > 1 && ordered[0].role === "assistant") {
      ordered.shift();
    }

    const out = [{ role: "system", content: systemPrompt }];
    for (const item of ordered) {
      const formatted = this._formatEntry(item, idMap);
      const prev = out[out.length - 1];
      if (prev && prev.role === item.role) {
        prev.content = `${prev.content}\n${formatted}`;
      } else {
        out.push({ role: item.role, content: formatted });
      }
    }

    if (out.length < 2 || out[out.length - 1].role !== "user") return [];
    return out;
  }
}
