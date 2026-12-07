// Rolling per-channel context window with mention & reply normalization.
function isRealName(s) {
  return Boolean(s && s !== "null" && String(s).trim().length > 0);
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

export function normalizeDiscordText(rawContent, msg, selfUserId) {
  let text = String(rawContent || "").trim();
  if (!text) return "";

  const mentionMap = new Map();
  if (Array.isArray(msg?.mentions)) {
    for (const u of msg.mentions) {
      if (!u?.id) continue;
      const name =
        (isRealName(u?.member?.nick) && u.member.nick) ||
        (isRealName(u?.global_name) && u.global_name) ||
        u.username ||
        u.id;
      mentionMap.set(u.id, name);
    }
  }

  text = text.replace(/<@!?(\d+)>/g, (_, id) => {
    if (selfUserId && id === selfUserId) return "";
    const name = mentionMap.get(id);
    return name ? `@${name}` : `@user`;
  });

  text = text.replace(/<a?:([A-Za-z0-9_]+):\d+>/g, ":$1:");

  return text.replace(/\s+/g, " ").trim();
}

export class ChannelContextStore {
  constructor({ maxMessages = 10, maxChars = 6000 } = {}) {
    this.maxMessages = maxMessages;
    this.maxChars = maxChars;
    this.channels = new Map();
  }

  _bucket(channelId) {
    let arr = this.channels.get(channelId);
    if (!arr) {
      arr = [];
      this.channels.set(channelId, arr);
    }
    return arr;
  }

  record(channelId, { id, role, author, text }) {
    if (!text) return;
    const arr = this._bucket(channelId);
    if (id) {
      const existing = arr.find((m) => m.id === id);
      if (existing) {
        existing.text = text;
        if (author) existing.author = author;
        return;
      }
    }
    arr.push({ id: id || null, role, author: author || null, text });
    while (arr.length > this.maxMessages * 2) arr.shift();
  }

  delete(channelId, messageId) {
    const arr = this.channels.get(channelId);
    if (!arr || !messageId) return;
    const idx = arr.findIndex((m) => m.id === messageId);
    if (idx >= 0) arr.splice(idx, 1);
  }

  buildPromptMessages(channelId, systemPrompt) {
    const arr = this.channels.get(channelId) || [];
    const recent = arr.slice(-this.maxMessages);
    const selected = [];
    let usedChars = systemPrompt.length;

    for (let i = recent.length - 1; i >= 0; i--) {
      const m = recent[i];
      const formatted =
        m.role === "assistant" ? m.text : `${m.author || "user"}: ${m.text}`;
      if (selected.length > 0 && usedChars + formatted.length > this.maxChars) break;
      selected.push({ role: m.role, content: formatted });
      usedChars += formatted.length;
    }
    selected.reverse();

    return [{ role: "system", content: systemPrompt }, ...selected];
  }
}
