#!/usr/bin/env node
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import zlib from "node:zlib";
import { loadConfig, getUserIdFromToken } from "./lib/config.mjs";
import { splitMessage } from "./lib/api.mjs";
import { DiscordGatewayClient } from "./lib/gateway.mjs";
import { LocalLlmClient, stripThinkTags } from "./lib/llm_client.mjs";
import { checkThermalGate } from "./lib/thermal.mjs";
import {
  ChannelContextStore,
  normalizeDiscordText,
  resolveAuthorHandle,
  resolveOutgoingMentions,
  stripEchoedSpeakerPrefix,
} from "./lib/context.mjs";
import { DiscordLlmBridge } from "./bot.mjs";

function makeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function makeCloseFrame(code, reason = "") {
  const r = Buffer.from(reason, "utf8");
  const payload = Buffer.alloc(2 + r.length);
  payload.writeUInt16BE(code, 0);
  r.copy(payload, 2);
  return makeWsFrame(0x8, payload);
}

class MockDiscordServer {
  constructor() {
    this.restHits = [];
    this.postedMessages = [];
    this.reactionsAdded = [];
    this.wsHeaders = [];
    this.wsReceived = [];
    this.sockets = new Set();
    this.rateLimitOnce = true;
    this.autoModBlockNext = false;
    this.autoModHits = 0;
    this.unknownRefNext = false;
    this.unknownRefHits = 0;
    this.connCount = 0;

    this.server = http.createServer((req, res) => this._handleHttp(req, res));
    this.server.on("upgrade", (req, socket) => this._handleUpgrade(req, socket));
  }

  async listen() {
    await new Promise((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const { port } = this.server.address();
    this.port = port;
    this.apiBase = `http://127.0.0.1:${port}/api/v10`;
    this.wsBase = `ws://127.0.0.1:${port}`;
    this.wsUrl = `${this.wsBase}/?v=10&encoding=json&compress=zlib-stream`;
  }

  async close() {
    for (const s of this.sockets) {
      try { s.destroy(); } catch {}
    }
    await new Promise((resolve) => this.server.close(resolve));
  }

  _handleHttp(req, res) {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const bodyStr = Buffer.concat(chunks).toString("utf8");
      const url = new URL(req.url, `http://127.0.0.1:${this.port}`);
      this.restHits.push({
        method: req.method,
        path: url.pathname,
        query: url.search,
        headers: {
          authorization: req.headers["authorization"],
          userAgent: req.headers["user-agent"],
          xSuperProperties: req.headers["x-super-properties"],
        },
        body: bodyStr ? JSON.parse(bodyStr) : null,
      });

      const sendJson = (code, obj, extraHeaders = {}) => {
        res.writeHead(code, { "Content-Type": "application/json", ...extraHeaders });
        res.end(JSON.stringify(obj));
      };

      if (req.method === "GET" && url.pathname === "/api/v10/users/@me") {
        return sendJson(200, { id: "900000000000000001", username: "self_user" });
      }
      if (req.method === "GET" && url.pathname === "/api/v10/channels/800000000000000001") {
        return sendJson(200, {
          id: "800000000000000001",
          guild_id: "700000000000000001",
          type: 0,
          name: "local-llm-test",
        });
      }
      if (req.method === "GET" && url.pathname === "/api/v10/channels/800000000000000001/messages") {
        const nowIso = new Date().toISOString();
        return sendJson(200, [
          {
            id: "100000000000000002",
            channel_id: "800000000000000001",
            content: "seeded reply to alice",
            timestamp: nowIso,
            message_reference: { message_id: "100000000000000001" },
            author: { id: "900000000000000001", username: "self_user" },
          },
          {
            id: "100000000000000001",
            channel_id: "800000000000000001",
            content: "Earlier message from Alice <:pepe_ok:555000000000000001>",
            timestamp: nowIso,
            author: { id: "900000000000000002", username: "alice", global_name: "the only way in" },
          },
          {
            id: "100000000000000000",
            channel_id: "800000000000000001",
            content: "AEG1:ciphertext_should_be_ignored",
            timestamp: nowIso,
            author: { id: "900000000000000002", username: "alice", global_name: "the only way in" },
          },
        ]);
      }
      if (req.method === "PUT" && url.pathname.includes("/reactions/") && url.pathname.endsWith("/@me")) {
        const parts = url.pathname.split("/");
        const emoji = decodeURIComponent(parts[parts.length - 2]);
        const messageId = parts[parts.length - 4];
        this.reactionsAdded.push({ messageId, emoji });
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/v10/channels/800000000000000001/messages") {
        if (this.rateLimitOnce) {
          this.rateLimitOnce = false;
          return sendJson(429, { retry_after: 0.15, message: "rate limited" }, { "Retry-After": "0.15" });
        }
        if (this.autoModBlockNext) {
          this.autoModBlockNext = false;
          this.autoModHits++;
          return sendJson(400, { message: "This content is blocked by this server.", code: 200000 });
        }
        if (this.unknownRefNext) {
          this.unknownRefNext = false;
          this.unknownRefHits++;
          return sendJson(400, {
            message: "Invalid Form Body",
            code: 50035,
            errors: {
              message_reference: {
                _errors: [{ code: "MESSAGE_REFERENCE_UNKNOWN_MESSAGE", message: "Unknown message" }],
              },
            },
          });
        }
        const parsed = JSON.parse(bodyStr);
        const msgObj = {
          id: String(200000000000000000n + BigInt(this.postedMessages.length + 1)),
          channel_id: "800000000000000001",
          ...parsed,
        };
        this.postedMessages.push(msgObj);
        return sendJson(200, msgObj);
      }
      sendJson(404, { message: "not found" });
    });
  }

  _handleUpgrade(req, socket) {
    this.connCount++;
    const connId = this.connCount;
    this.sockets.add(socket);
    this.wsHeaders.push({
      connId,
      url: req.url,
      userAgent: req.headers["user-agent"],
      xSuperProperties: req.headers["x-super-properties"],
    });

    const key = req.headers["sec-websocket-key"];
    const accept = crypto
      .createHash("sha1")
      .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");

    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n",
      ].join("\r\n")
    );

    const def = zlib.createDeflate();
    const outBufs = [];
    def.on("data", (c) => outBufs.push(c));

    const sendCompressed = (obj) =>
      new Promise((resolve) => {
        const raw = JSON.stringify(obj);
        def.write(raw);
        def.flush(zlib.constants.Z_SYNC_FLUSH, () => {
          const compressed = Buffer.concat(outBufs);
          outBufs.length = 0;
          const mid = Math.max(1, Math.floor(compressed.length / 2));
          socket.write(makeWsFrame(0x2, compressed.subarray(0, mid)));
          socket.write(makeWsFrame(0x2, compressed.subarray(mid)));
          resolve();
        });
      });

    const sendClose = (code, reason) => {
      try {
        socket.write(makeCloseFrame(code, reason));
        socket.end();
      } catch {}
    };

    const connObj = { connId, socket, sendCompressed, sendClose };
    this.activeConn = connObj;

    let buf = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        const need = off + (masked ? 4 : 0) + len;
        if (buf.length < need) return;
        let payload = buf.subarray(off + (masked ? 4 : 0), need);
        if (masked) {
          const mask = buf.subarray(off, off + 4);
          payload = Buffer.from(payload);
          for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        }
        buf = buf.subarray(need);

        if (opcode === 0x1) {
          const msg = JSON.parse(payload.toString("utf8"));
          this.wsReceived.push({ connId, ...msg });
          if (this.onClientOp) this.onClientOp(connObj, msg);
        } else if (opcode === 0x8) {
          socket.end();
        }
      }
    });

    socket.on("close", () => {
      this.sockets.delete(socket);
      try { def.close(); } catch {}
    });

    sendCompressed({ op: 10, d: { heartbeat_interval: 15000 } });
  }
}

async function waitFor(fn, timeoutMs = 25000, label = "condition") {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`);
}

async function run() {
  const fakeUserId = "900000000000000001";
  const fakeToken = `${Buffer.from(fakeUserId).toString("base64")}.XFAKE0.SIGNATURE_FOR_LOCAL_TEST_ONLY`;
  assert.equal(getUserIdFromToken(fakeToken), fakeUserId, "token userId decode");

  // 1. LLM client payload & <think> stripping
  const testLlm = new LocalLlmClient({ baseUrl: "http://127.0.0.1:18080", model: "dark-roast-9b", maxTokens: 110 });
  const payload = testLlm.buildPayload([{ role: "user", content: "hi" }]);
  assert.deepEqual(payload.chat_template_kwargs, { enable_thinking: false }, "enable_thinking=false required");
  assert.equal(payload.max_tokens, 110, "tight max_tokens");
  assert.equal(stripThinkTags("<think>secret</think>actual reply"), "actual reply", "paired think strip");
  assert.equal(stripThinkTags("leaked reasoning</think>clean reply"), "clean reply", "orphan closing think strip");
  assert.equal(stripThinkTags("ok <think>unterminated"), "ok", "unclosed think strip");

  // 2. Reply-chain-first memory: busy channel chatter must NOT evict active reply chain
  const now = Date.now();
  const ctxStore = new ChannelContextStore({
    maxChainTurns: 6,
    maxRecentMessages: 3,
    maxMessages: 8,
    maxChars: 2200,
    ttlMs: 600000,
    bgTtlMs: 90000,
  });
  ctxStore.record("c1", { id: "m1", role: "user", author: "alice", text: "my favorite number is 42", ts: now - 200000 });
  ctxStore.record("c1", { id: "m2", role: "assistant", text: "noted, 42 it is", replyToId: "m1", ts: now - 195000 });
  for (let i = 3; i <= 12; i++) {
    ctxStore.record("c1", {
      id: `m${i}`,
      role: "user",
      author: `chatter${i}`,
      text: `unrelated spam ${i}`,
      ts: now - (15 - i) * 5000,
    });
  }
  ctxStore.record("c1", {
    id: "m13",
    role: "user",
    author: "alice",
    text: "what number did i say?",
    replyToId: "m2",
    ts: now,
  });

  const chainPrompt = ctxStore.buildPromptMessages("c1", "STATIC_SYS", { targetMessageId: "m13", now });
  assert.equal(chainPrompt[0].content, "STATIC_SYS");
  assert.equal(chainPrompt.length, 4, "system + user(bg+m1) + assistant(m2) + user(m13)");
  for (let i = 2; i < chainPrompt.length; i++) {
    assert.notEqual(chainPrompt[i].role, chainPrompt[i - 1].role, "strict user/assistant alternation");
  }
  assert.equal(chainPrompt[1].role, "user");
  assert.ok(chainPrompt[1].content.includes("@alice: my favorite number is 42"), "reply-chain root preserved");
  assert.equal(chainPrompt[1].content.includes("unrelated spam"), false, "busy chatter must not bleed into explicit reply chain");
  assert.equal(chainPrompt[2].role, "assistant");
  assert.equal(chainPrompt[2].content, "noted, 42 it is");
  assert.equal(chainPrompt[3].role, "user");
  assert.equal(chainPrompt[3].content, "@alice: what number did i say?", "reply target isolated without meta walls");
  assert.equal(chainPrompt[3].content.includes("Reply ONLY"), false, "no meta-instruction walls");

  // Stale background chatter (>90s) dropped on fresh mention
  ctxStore.record("c2", { id: "s1", role: "user", author: "bob", text: "ancient topic", ts: now - 180000 });
  ctxStore.record("c2", { id: "s2", role: "user", author: "alice", text: "new question", ts: now });
  const freshPrompt = ctxStore.buildPromptMessages("c2", "STATIC_SYS", { targetMessageId: "s2", now });
  assert.equal(freshPrompt.length, 2);
  assert.equal(freshPrompt[1].content, "@alice: new question", "stale bg chatter dropped");

  // Immediate direct reply parent older than ttlMs is still preserved
  ctxStore.record("c2b", { id: "old1", role: "user", author: "bob", text: "old parent topic", ts: now - 900000 });
  ctxStore.record("c2b", { id: "old2", role: "user", author: "alice", text: "thoughts?", replyToId: "old1", ts: now });
  const oldParentPrompt = ctxStore.buildPromptMessages("c2b", "STATIC_SYS", { targetMessageId: "old2", now });
  assert.ok(oldParentPrompt[1].content.includes("@bob: old parent topic"), "immediate reply parent preserved past ttlMs");

  // Third-party reply chain formatted cleanly with target isolated
  ctxStore.record("c3", { id: "t1", role: "user", author: "bob", text: "rust beats go", ts: now - 150000 });
  ctxStore.record("c3", { id: "t2", role: "user", author: "alice", text: "is he right?", replyToId: "t1", ts: now });
  const thirdPartyPrompt = ctxStore.buildPromptMessages("c3", "STATIC_SYS", { targetMessageId: "t2", now });
  assert.ok(thirdPartyPrompt[1].content.includes("@bob: rust beats go"));
  assert.ok(thirdPartyPrompt[1].content.includes("Message to you:\n@alice (replying to @bob): is he right?"));

  // Busy-channel background chatter (including an unrelated prior bot reply) must be quarantined from target
  ctxStore.record("c4", { id: "b1", role: "assistant", text: "gigachad mode activated.", ts: now - 30000 });
  ctxStore.record("c4", { id: "b2", role: "user", author: "frosty", text: "peanut native is slop", ts: now - 10000 });
  ctxStore.record("c4", { id: "b3", role: "user", author: "vicezedo", text: "ping @ahmedoope", ts: now });
  const bgQuarantine = ctxStore.buildPromptMessages("c4", "STATIC_SYS", {
    targetMessageId: "b3",
    now,
    selfHandle: "larp1ss0",
  });
  assert.equal(bgQuarantine.length, 2, "non-chain assistant must not create fake assistant turn");
  assert.ok(bgQuarantine[1].content.includes("Recent chat (for context only):\n(you): gigachad mode activated."));
  assert.ok(bgQuarantine[1].content.includes("@frosty: peanut native is slop"));
  assert.ok(bgQuarantine[1].content.endsWith("Message to you:\n@vicezedo: ping @ahmedoope"));

  // Standalone bot message replied to directly must be kept as text context instead of dropped
  ctxStore.record("c5", { id: "a1", role: "assistant", text: "standing by", ts: now - 20000 });
  ctxStore.record("c5", { id: "a2", role: "user", author: "alice", text: "still awake?", replyToId: "a1", ts: now });
  const orphanBotReply = ctxStore.buildPromptMessages("c5", "STATIC_SYS", { targetMessageId: "a2", now });
  assert.equal(orphanBotReply.length, 2);
  assert.ok(orphanBotReply[1].content.includes("Your earlier message:\nstanding by"));
  assert.ok(orphanBotReply[1].content.endsWith("Message to you:\n@alice: still awake?"));

  // Implicit @mention thread stitching: another bot/user pings @Self across 5 turns WITHOUT Discord reply arrow
  ctxStore.record("c6", { id: "d1", role: "user", author: "crueter", text: "defend your socks or admit defeat", addressedToSelf: true, ts: now - 60000 });
  ctxStore.record("c6", { id: "d2", role: "assistant", text: "socks clear easily", replyToId: "d1", ts: now - 50000 });
  ctxStore.record("c6", { id: "d3", role: "user", author: "crueter", text: "cotton is a lie, posture wins", addressedToSelf: true, ts: now - 40000 });
  ctxStore.record("c6", { id: "d4", role: "assistant", text: "posture is cope", replyToId: "d3", ts: now - 30000 });
  ctxStore.record("c6", { id: "d5", role: "user", author: "bystander", text: "random unrelated chatter", addressedToSelf: false, ts: now - 15000 });
  ctxStore.record("c6", { id: "d6", role: "user", author: "crueter", text: "armpits win the war", addressedToSelf: true, ts: now });
  const stitched = ctxStore.buildPromptMessages("c6", "STATIC_SYS", { targetMessageId: "d6", now });
  assert.equal(stitched.length, 6, "5 alternating turns (sys + u/a/u/a/u) stitched without replyToId");
  assert.equal(stitched[1].content.includes("unrelated chatter"), false, "bystander chatter must not bleed into stitched thread");
  assert.ok(stitched[1].content.includes("@crueter: defend your socks or admit defeat"), "opening premise preserved");
  assert.equal(stitched[2].role, "assistant");
  assert.equal(stitched[2].content, "socks clear easily");
  assert.equal(stitched[3].role, "user");
  assert.equal(stitched[3].content, "@crueter: cotton is a lie, posture wins");
  assert.equal(stitched[4].role, "assistant");
  assert.equal(stitched[4].content, "posture is cope");
  assert.equal(stitched[5].role, "user");
  assert.equal(stitched[5].content, "@crueter: armpits win the war");

  // Explicit reply chain must NEVER bridge across non-reply gaps into older unrelated topics
  ctxStore.record("c7", { id: "e1", role: "user", author: "vicezedo", text: "old topic slavery", addressedToSelf: true, ts: now - 60000 });
  ctxStore.record("c7", { id: "e2", role: "assistant", text: "endless coffee supply", replyToId: "e1", ts: now - 55000 });
  ctxStore.record("c7", { id: "e3", role: "user", author: "vicezedo", text: "debate gender", addressedToSelf: true, ts: now - 30000 });
  ctxStore.record("c7", { id: "e4", role: "assistant", text: "men would cook more", replyToId: "e3", ts: now - 25000 });
  ctxStore.record("c7", { id: "e5", role: "user", author: "vicezedo", text: "new question about history", replyToId: "e4", addressedToSelf: true, ts: now });
  const isolated = ctxStore.buildPromptMessages("c7", "STATIC_SYS", { targetMessageId: "e5", now });
  const joinedIso = isolated.map((m) => m.content).join("\n");
  assert.equal(isolated.length, 4, "only explicit reply chain e3->e4->e5 included");
  assert.equal(joinedIso.includes("endless coffee supply"), false, "unrelated older topic must NOT bleed across reply boundary");
  assert.equal(joinedIso.includes("old topic slavery"), false, "unrelated older prompt must NOT bleed across reply boundary");

  // 3. Clean @username handles, custom emoji stripping, speaker prefix stripping, space/Unicode mentions
  assert.equal(
    resolveAuthorHandle({ author: { username: "wayin_99", global_name: "the only way in" }, member: { nick: "The Only Way In" } }),
    "wayin_99",
    "prompt speaker handle must use clean username"
  );
  assert.equal(
    normalizeDiscordText(
      "hey <@900000000000000001> <:pepe_ok:555> check <@444> https://cdn.discordapp.com/attachments/1/2/a.png",
      { mentions: [{ id: "444", username: "wayin_99", global_name: "the only way in" }] },
      fakeUserId
    ),
    "hey check @wayin_99 [media]",
    "custom emoji stripped, clean @username mention, CDN collapsed"
  );
  assert.equal(
    stripEchoedSpeakerPrefix("Message to you: (vicezedo) @vicezedo: hello", { authorNames: ["vicezedo"], selfNames: ["larp1ss0"] }),
    "hello",
    "strip echoed speaker prefixes and target header"
  );
  assert.equal(
    stripEchoedSpeakerPrefix("@larp1ss0 fine, you win", { authorNames: ["crueter"], selfNames: ["larp1ss0"] }),
    "fine, you win",
    "strip leading self-handle even without colon"
  );

  ctxStore.rememberUser("c1", { id: "111", username: "vicezedo", global_name: "vicezedo" });
  ctxStore.rememberUser("c1", { id: "222", username: "maksim_algo", global_name: "Максим о алго" });
  ctxStore.rememberUser("c1", { id: "333", username: "2_1beta", global_name: "ball knower" });
  ctxStore.rememberUser("c1", { id: "444", username: "wayin_99", global_name: "the only way in" });
  const mentionOut = resolveOutgoingMentions(
    "@ vicezedo: yo @ Максим о алго, @ the only way in, @ballknower, @everyone and <@&999>",
    ctxStore.getParticipants("c1"),
    { skipUserId: "111" }
  );
  assert.equal(
    mentionOut,
    "yo <@222>, <@444>, <@333>, @\u200beveryone and",
    "space-tolerant + Unicode + multi-word + compact mentions + skip replied user + strip role ping"
  );

  // 4. Bot prefix rejection & message splitting
  let rejectedBot = false;
  try {
    loadConfig("/nonexistent/.env", { DISCORD_TOKEN: "Bot abc.def.ghi" });
  } catch (e) {
    rejectedBot = e.message.includes("user account mode");
  }
  assert.equal(rejectedBot, true, "must reject Bot-prefixed token");
  const chunks = splitMessage("word ".repeat(600), 2000);
  assert.ok(chunks.length === 2 && chunks.every((c) => c.length <= 2000), "splitMessage <= 2000");

  // 5. Live local LLM + Mock Discord integration
  const mock = new MockDiscordServer();
  await mock.listen();

  mock.onClientOp = async (conn, msg) => {
    if (msg.op === 2) {
      await conn.sendCompressed({
        op: 0, t: "READY", s: 1,
        d: {
          session_id: "sess_test_123",
          resume_gateway_url: mock.wsBase,
          user: { id: fakeUserId, username: "self_user" },
        },
      });
    } else if (msg.op === 6) {
      await conn.sendCompressed({ op: 0, t: "RESUMED", s: 9, d: {} });
    } else if (msg.op === 1) {
      await conn.sendCompressed({ op: 11, d: null });
    }
  };

  const cfg = loadConfig("/nonexistent/.env", {
    DISCORD_TOKEN: fakeToken,
    DISCORD_CHANNELS: "800000000000000001",
    DISCORD_TRIGGER_MODE: "mention_or_reply",
    DISCORD_API_BASE: mock.apiBase,
    DISCORD_GATEWAY_URL: mock.wsUrl,
    LLM_BASE_URL: "http://127.0.0.1:18080",
    LLM_MODEL: "dark-roast-9b",
    LLM_MAX_TOKENS: "64",
    COOLDOWN_CHANNEL_MS: "600",
    COOLDOWN_USER_MS: "400",
    LOG_LEVEL: "info",
  });

  const bridge = new DiscordLlmBridge(cfg);
  await bridge.start();

  await waitFor(
    () => mock.wsReceived.some((m) => m.op === 14 && m.d?.guild_id === "700000000000000001"),
    5000,
    "OP 14 guild subscribe"
  );

  // Confirm ZERO guild emoji scraping calls were made
  assert.equal(
    mock.restHits.some((h) => h.path.includes("/emojis")),
    false,
    "must NEVER scrape guild emojis"
  );

  // Confirm seeded AEG1 ciphertext skipped and replyToId preserved on seeded messages
  const seededArr = bridge.context.channels.get("800000000000000001") || [];
  assert.equal(seededArr.some((m) => m.text.includes("AEG1:")), false, "AEG1 ciphertext skipped");
  const seededReply = seededArr.find((m) => m.id === "100000000000000002");
  assert.equal(seededReply?.replyToId, "100000000000000001", "seeded replyToId preserved");

  // Capture static system prompt before turns & verify protocol rules survive custom prompt
  const sysPromptBefore = bridge.systemPrompt;
  assert.equal(sysPromptBefore.includes("@self_user"), false, "self handle must NOT be injected into system prompt");
  assert.ok(sysPromptBefore.includes("exact @handle"), "static mention rule present");
  assert.equal(sysPromptBefore.includes("@username"), false, "must NOT include literal @username placeholder");

  // Trigger routing checks: ignore messages addressed to another user
  assert.equal(
    bridge._shouldRespond({
      guild_id: "700000000000000001",
      content: "<@900000000000000051> thoughts?",
      mentions: [{ id: "900000000000000051" }, { id: fakeUserId }],
      referenced_message: { id: "100000000000000002", author: { id: fakeUserId } },
    }),
    false,
    "must NOT butt in when reply to bot opens with @OtherUser"
  );
  assert.equal(
    bridge._shouldRespond({
      guild_id: "700000000000000001",
      content: `<@900000000000000051> ping <@${fakeUserId}>`,
      mentions: [{ id: "900000000000000051" }, { id: fakeUserId }],
    }),
    false,
    "must NOT trigger on '@OtherUser ping @Self'"
  );
  assert.equal(
    bridge._shouldRespond({
      guild_id: "700000000000000001",
      content: `hey <@900000000000000051> check this`,
      mentions: [{ id: "900000000000000051" }],
      referenced_message: { id: "100000000000000002", author: { id: fakeUserId } },
    }),
    false,
    "must NOT butt in when reply to bot explicitly pings only another user"
  );
  assert.equal(
    bridge._shouldRespond({
      guild_id: "700000000000000001",
      content: `<@${fakeUserId}> ping <@900000000000000099>`,
      mentions: [{ id: fakeUserId }, { id: "900000000000000099" }],
    }),
    true,
    "must trigger when message addresses @Self"
  );
  assert.equal(
    bridge._shouldRespond({
      guild_id: "700000000000000001",
      content: "ping <@900000000000000051>",
      mentions: [{ id: "900000000000000051" }],
      referenced_message: { id: "100000000000000002", author: { id: fakeUserId } },
    }),
    true,
    "must trigger when reply to bot asks to ping @OtherUser"
  );

  // Test A: live reply with 429 retry + safe allowed_mentions + zero reactions
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 2,
    d: {
      id: "100000000000000012",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: `<@${fakeUserId}> remember the code word banana and tell me 7 + 5`,
      author: { id: "900000000000000002", username: "alice", global_name: "the only way in" },
      mentions: [{ id: fakeUserId, username: "self_user" }],
    },
  });

  await waitFor(() => mock.postedMessages.length >= 1, 25000, "live LLM reply posted");
  const postedA = mock.postedMessages[0];
  assert.ok(postedA.content && postedA.content.length > 0, "non-empty live reply");
  assert.equal(postedA.content.startsWith("@alice:"), false, "no echoed speaker prefix");
  assert.equal(mock.reactionsAdded.length, 0, "zero reactions added");
  assert.deepEqual(postedA.allowed_mentions, { parse: ["users"], replied_user: true }, "safe allowed_mentions");
  assert.equal(bridge.systemPrompt, sysPromptBefore, "system prompt must remain static across turns");

  // Test B: busy-channel burst (8 unrelated messages), then Alice replies to Test A -> reply chain preserved
  for (let i = 0; i < 8; i++) {
    await mock.activeConn.sendCompressed({
      op: 0, t: "MESSAGE_CREATE", s: 3 + i,
      d: {
        id: String(100000000000000020n + BigInt(i)),
        channel_id: "800000000000000001",
        guild_id: "700000000000000001",
        content: `random channel noise number ${i}`,
        author: { id: String(900000000000000010n + BigInt(i)), username: `chatter${i}` },
      },
    });
  }
  await new Promise((r) => setTimeout(r, 700));
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 12,
    d: {
      id: "100000000000000030",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: "what was the code word i told you?",
      message_reference: { message_id: postedA.id },
      author: { id: "900000000000000002", username: "alice", global_name: "the only way in" },
    },
  });

  await waitFor(() => mock.postedMessages.length >= 2, 25000, "live reply-chain follow-up posted");
  const postedB = mock.postedMessages[1];
  assert.ok(postedB.content.toLowerCase().includes("banana"), `reply-chain recall expected banana, got: ${postedB.content}`);

  // Test B2: Busy-channel distraction + direct ping request -> bot must obey target, not answer background chatter
  await new Promise((r) => setTimeout(r, 700));
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 121,
    d: {
      id: "1000000000000000301",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: "Some guy is preaching that peanut native is not slop",
      author: { id: "900000000000000050", username: "frosty" },
    },
  });
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 122,
    d: {
      id: "1000000000000000302",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: "peanut native is artisanal hand pressed slop",
      author: { id: "900000000000000051", username: "crueter" },
    },
  });
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 123,
    d: {
      id: "1000000000000000303",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: `<@${fakeUserId}> ping <@900000000000000099>`,
      author: { id: "900000000000000003", username: "vicezedo" },
      mentions: [
        { id: fakeUserId, username: "self_user" },
        { id: "900000000000000099", username: "ahmedoope" },
      ],
    },
  });
  await waitFor(() => mock.postedMessages.length >= 3, 25000, "live busy-channel ping reply posted");
  const postedB2 = mock.postedMessages[2];
  assert.ok(
    postedB2.content.includes("<@900000000000000099>"),
    `expected resolved ping <@900000000000000099> under busy chatter, got: ${postedB2.content}`
  );
  assert.equal(
    postedB2.content.toLowerCase().includes("peanut"),
    false,
    `bot must not get hijacked by background peanut chatter, got: ${postedB2.content}`
  );

  // Test C: AutoMod block (200000) -> silent log ONLY, zero public notice, zero reactions
  await new Promise((r) => setTimeout(r, 700));
  mock.autoModBlockNext = true;
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 13,
    d: {
      id: "100000000000000031",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: `<@${fakeUserId}> say hi`,
      author: { id: "900000000000000002", username: "alice", global_name: "the only way in" },
      mentions: [{ id: fakeUserId, username: "self_user" }],
    },
  });
  await waitFor(() => mock.autoModHits >= 1, 25000, "AutoMod 200000 hit");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(mock.postedMessages.length, 3, "AutoMod block must NOT post public notice");
  assert.equal(mock.reactionsAdded.length, 0, "AutoMod block must NOT add reaction");

  // Test D: Deleted target (50035) -> silent log ONLY, zero public notice, zero reactions
  await new Promise((r) => setTimeout(r, 700));
  mock.unknownRefNext = true;
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 14,
    d: {
      id: "100000000000000032",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: `<@${fakeUserId}> say yo`,
      author: { id: "900000000000000002", username: "alice", global_name: "the only way in" },
      mentions: [{ id: fakeUserId, username: "self_user" }],
    },
  });
  await waitFor(() => mock.unknownRefHits >= 1, 25000, "50035 unknown ref hit");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(mock.postedMessages.length, 3, "deleted target must NOT post public notice");
  assert.equal(mock.reactionsAdded.length, 0, "deleted target must NOT add reaction");

  // Test E: OP 7 RECONNECT -> OP 6 RESUME
  await mock.activeConn.sendCompressed({ op: 7, d: null });
  await waitFor(
    () => mock.wsReceived.some((m) => m.op === 6 && m.d?.session_id === "sess_test_123"),
    8000,
    "OP 6 RESUME"
  );

  // Test F: Thermal gate & fatal 4004 stop
  const okCheck = checkThermalGate({ enabled: true, battMaxC: 90.0, skinMaxC: 90.0, npuMaxC: 110.0 });
  assert.equal(okCheck.ok, true);

  bridge.stop();

  let fatalSeen = false;
  const gwFatal = new DiscordGatewayClient(fakeToken, { url: mock.wsUrl });
  gwFatal.on("disconnected", ({ fatal }) => { if (fatal) fatalSeen = true; });
  mock.onClientOp = (conn, msg) => { if (msg.op === 2) conn.sendClose(4004, "Authentication failed"); };
  gwFatal.connect();
  await waitFor(() => fatalSeen, 5000, "fatal 4004");
  assert.equal(gwFatal.shouldConnect, false);
  gwFatal.shutdown();

  await mock.close();

  console.log("VERIFY_SUMMARY:", JSON.stringify({
    status: "PASS",
    enable_thinking_false_and_think_strip: true,
    static_kv_cache_system_prompt: true,
    reply_chain_first_under_busy_chatter: true,
    clean_username_and_space_unicode_mentions: true,
    zero_emoji_scraping_and_zero_reactions: true,
    silent_automod_and_deleted_target: true,
    op6_resume_and_fatal_4004: true,
    live_reply_turn1: postedA.content,
    live_reply_turn2_chain_recall: postedB.content,
    live_reply_busy_ping: postedB2.content,
    thermals_c: okCheck.temps,
  }, null, 2));
}

run().catch((err) => {
  console.error("VERIFY_FAILED:", err);
  process.exit(1);
});
