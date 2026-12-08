#!/usr/bin/env node
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import zlib from "node:zlib";
import { loadConfig, getUserIdFromToken } from "./lib/config.mjs";
import { splitMessage } from "./lib/api.mjs";
import { DiscordGatewayClient } from "./lib/gateway.mjs";
import { checkThermalGate } from "./lib/thermal.mjs";
import {
  ChannelContextStore,
  detectRefusal,
  parseModelActions,
  resolveOutgoingEmojis,
  resolveOutgoingMentions,
  selectRelevantEmojis,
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
        return sendJson(200, { id: "900000000000000001", username: "self_user", premium_type: 0 });
      }
      if (req.method === "GET" && url.pathname === "/api/v10/channels/800000000000000001") {
        return sendJson(200, {
          id: "800000000000000001",
          guild_id: "700000000000000001",
          type: 0,
          name: "local-llm-test",
        });
      }
      if (req.method === "GET" && url.pathname === "/api/v10/guilds/700000000000000001/emojis") {
        return sendJson(200, [
          { id: "555000000000000001", name: "pepe_ok", animated: false, available: true },
          { id: "555000000000000002", name: "spin_cat", animated: true, available: true },
          { id: "555000000000000003", name: "fire_pog", animated: false, available: true },
        ]);
      }
      if (req.method === "GET" && url.pathname === "/api/v10/channels/800000000000000001/messages") {
        return sendJson(200, [
          {
            id: "100000000000000002",
            channel_id: "800000000000000001",
            content: "[blocked by server automod]",
            author: { id: "900000000000000001", username: "self_user" },
          },
          {
            id: "100000000000000001",
            channel_id: "800000000000000001",
            content: "Earlier message from Alice",
            author: { id: "900000000000000002", username: "alice", global_name: "Alice" },
          },
          {
            id: "100000000000000000",
            channel_id: "800000000000000001",
            content: "AEG1:ciphertext_should_be_ignored",
            author: { id: "900000000000000002", username: "alice", global_name: "Alice" },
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

async function waitFor(fn, timeoutMs = 20000, label = "condition") {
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

  // 1. Unit tests for strict turn alternation, speaker stripping, Unicode mentions, contextual emojis, reactions, refusals
  const ctxStore = new ChannelContextStore({ maxMessages: 8, maxChars: 2400 });
  ctxStore.record("c1", { id: "m1", role: "user", author: "Alice", text: "first msg" });
  ctxStore.record("c1", { id: "m2", role: "user", author: "Bob", text: "second msg" });
  ctxStore.record("c1", { id: "r1", role: "assistant", text: "old reply" });
  const anchored = ctxStore.buildPromptMessages("c1", "sys", { targetMessageId: "m2" });
  assert.equal(anchored.length, 2, "consecutive user messages merged into 1 user turn");
  assert.equal(anchored[1].role, "user", "prompt must end on user turn");
  assert.ok(anchored[1].content.includes("- Alice: first msg"), "background message formatted");
  assert.ok(anchored[1].content.includes("Reply ONLY to this message from Bob:\nsecond msg"), "target message isolated");

  assert.equal(
    stripEchoedSpeakerPrefix("(vicezedo) @vicezedo: hello", { authorNames: ["vicezedo"], selfNames: ["larp1ss0"] }),
    "hello",
    "strip echoed speaker prefixes"
  );

  ctxStore.rememberUser("c1", { id: "111", username: "vicezedo", global_name: "vicezedo" });
  ctxStore.rememberUser("c1", { id: "222", username: "maksim_algo", global_name: "Максим о алго" });
  ctxStore.rememberUser("c1", { id: "333", username: "2_1beta", global_name: "ball knower" });
  const mentionOut = resolveOutgoingMentions(
    "@vicezedo: yo @Максим о алго and @ballknower and @everyone",
    ctxStore.getParticipants("c1"),
    { skipUserId: "111" }
  );
  assert.equal(mentionOut, "yo <@222> and <@333> and @\u200beveryone", "Unicode + compact alias mention + skip replied user");

  const emojiMap = new Map([
    ["pepe_ok", { id: "555000000000000001", name: "pepe_ok", animated: false }],
    ["fire_pog", { id: "555000000000000003", name: "fire_pog", animated: false }],
  ]);
  assert.equal(
    selectRelevantEmojis({ emojiMap, recentEmojiNames: [], triggerText: "hello there", favoriteEmojis: [], maxCount: 6 }).length,
    0,
    "zero unrelated emojis injected into prompt"
  );
  const relEmojis = selectRelevantEmojis({
    emojiMap,
    recentEmojiNames: ["pepe_ok"],
    triggerText: "that play was fire",
    favoriteEmojis: [],
    maxCount: 6,
  });
  assert.deepEqual(relEmojis.map((e) => e.name), ["pepe_ok", "fire_pog"], "contextual emoji match");

  assert.equal(
    resolveOutgoingEmojis(":pepe_ok: :fire_pog: :pepe_ok: :unknown:", emojiMap, { maxCustomEmojis: 2 }),
    "<:pepe_ok:555000000000000001> <:fire_pog:555000000000000003> :unknown:",
    "custom emoji output cap"
  );

  const act = parseModelActions("done <<react:💀>", emojiMap, { allowReactions: true, maxReactions: 1 });
  assert.equal(act.text, "done");
  assert.deepEqual(act.reactions, ["💀"]);
  const act2 = parseModelActions("nice [react: 🔥, :pepe_ok:]", emojiMap, { allowReactions: true, maxReactions: 1 });
  assert.equal(act2.text, "nice");
  assert.deepEqual(act2.reactions, ["🔥"]);
  assert.equal(detectRefusal("I'm sorry, but I cannot assist with that request.").refused, true);
  assert.equal(detectRefusal("sure 7 + 5 is 12").refused, false);

  // 2. Bot prefix rejection & message splitting
  let rejectedBot = false;
  try {
    loadConfig("/nonexistent/.env", { DISCORD_TOKEN: "Bot abc.def.ghi" });
  } catch (e) {
    rejectedBot = e.message.includes("user account mode");
  }
  assert.equal(rejectedBot, true, "must reject Bot-prefixed token");
  const chunks = splitMessage("word ".repeat(600), 2000);
  assert.ok(chunks.length === 2 && chunks.every((c) => c.length <= 2000), "splitMessage <= 2000");

  // 3. Live local LLM + Mock Discord integration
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
    LLM_MODEL: "qwen3.5-4b",
    LLM_MAX_TOKENS: "64",
    COOLDOWN_CHANNEL_MS: "1000",
    COOLDOWN_USER_MS: "500",
    LOG_LEVEL: "info",
  });

  const bridge = new DiscordLlmBridge(cfg);
  await bridge.start();

  await waitFor(
    () => mock.wsReceived.some((m) => m.op === 14 && m.d?.guild_id === "700000000000000001"),
    5000,
    "OP 14 guild subscribe"
  );

  // Verify seeded automod notice was skipped from context
  const seededArr = bridge.context.channels.get("800000000000000001") || [];
  assert.equal(seededArr.some((m) => m.text.includes("blocked by server automod")), false, "seeded notice excluded");

  // Verify non-Nitro loaded static emojis only
  const loadedEmojis = bridge.guildEmojis.get("700000000000000001");
  assert.equal(loadedEmojis.has("pepe_ok"), true);
  assert.equal(loadedEmojis.has("spin_cat"), false);

  // Test A: live reply with 429 retry + safe allowed_mentions
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 2,
    d: {
      id: "100000000000000012",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: `<@${fakeUserId}> what is 7 + 5? reply in one short sentence`,
      author: { id: "900000000000000002", username: "alice", global_name: "Alice" },
      mentions: [{ id: fakeUserId, username: "self_user" }],
    },
  });

  await waitFor(() => mock.postedMessages.length >= 1, 25000, "live LLM reply posted");
  const posted = mock.postedMessages[0];
  assert.ok(posted.content && posted.content.length > 0, "non-empty live reply");
  assert.equal(posted.content.startsWith("(Alice)"), false, "no echoed speaker prefix");
  assert.equal(mock.reactionsAdded.filter((r) => r.messageId === "100000000000000012").length, 0, "no unsolicited reaction");
  assert.deepEqual(posted.allowed_mentions, { parse: ["users"], replied_user: true }, "safe allowed_mentions");

  // Test B: AutoMod block -> visible reaction + notice, and echoed notice NEVER enters LLM context
  await new Promise((r) => setTimeout(r, 1100));
  mock.autoModBlockNext = true;
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 3,
    d: {
      id: "100000000000000015",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: `<@${fakeUserId}> say hello world in two words`,
      author: { id: "900000000000000002", username: "alice", global_name: "Alice" },
      mentions: [{ id: fakeUserId, username: "self_user" }],
    },
  });

  await waitFor(() => mock.postedMessages.length >= 2, 25000, "AutoMod fallback notice posted");
  const noticeMsg = mock.postedMessages[1];
  assert.equal(noticeMsg.content, "[blocked by server automod]", "visible block notice");
  assert.ok(
    mock.reactionsAdded.some((r) => r.messageId === "100000000000000015" && r.emoji === "🚫"),
    "visible block reaction"
  );

  // Simulate Gateway echoing the automod notice back from selfUserId -> must stay out of context!
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 4,
    d: {
      id: noticeMsg.id,
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: noticeMsg.content,
      author: { id: fakeUserId, username: "self_user" },
    },
  });
  await new Promise((r) => setTimeout(r, 150));
  const ctxAfterBlock = bridge.context.channels.get("800000000000000001") || [];
  assert.equal(
    ctxAfterBlock.some((m) => m.text.includes("blocked by server automod")),
    false,
    "automod notice must NEVER pollute LLM context"
  );

  // Test C: Deleted message (HTTP 400 code 50035) -> dropped cleanly with zero cascade notice/reaction
  await new Promise((r) => setTimeout(r, 1100));
  mock.unknownRefNext = true;
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 5,
    d: {
      id: "100000000000000016",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: `<@${fakeUserId}> say hi in two words`,
      author: { id: "900000000000000002", username: "alice", global_name: "Alice" },
      mentions: [{ id: fakeUserId, username: "self_user" }],
    },
  });
  await waitFor(() => mock.unknownRefHits >= 1, 25000, "50035 unknown ref hit");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(mock.postedMessages.length, 2, "deleted target must NOT post bogus error notice");
  assert.equal(
    mock.reactionsAdded.some((r) => r.messageId === "100000000000000016"),
    false,
    "deleted target must NOT trigger bogus reaction"
  );

  // Test D: OP 7 RECONNECT -> OP 6 RESUME
  await mock.activeConn.sendCompressed({ op: 7, d: null });
  await waitFor(
    () => mock.wsReceived.some((m) => m.op === 6 && m.d?.session_id === "sess_test_123"),
    8000,
    "OP 6 RESUME"
  );

  // Test E: Fatal 4004 stops reconnect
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
    turn_alternation_and_prefix_strip: true,
    unicode_mentions_and_skip_reply_user: true,
    contextual_emojis_and_cap: true,
    automod_loop_prevention: true,
    deleted_msg_50035_graceful: true,
    op6_resume_and_fatal_4004: true,
    live_llm_reply: posted.content,
    thermals_c: okCheck.temps,
  }, null, 2));
}

run().catch((err) => {
  console.error("VERIFY_FAILED:", err);
  process.exit(1);
});
