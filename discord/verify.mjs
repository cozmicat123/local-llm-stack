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
import {
  CloudLlmClient,
  SAFETY_SETTINGS_OFF,
  buildGenerateContentBody,
  cooldownMsForStatus,
  extractVisibleText,
  parseModelSpec,
} from "./lib/cloud_client.mjs";
import {
  EmojiGuard,
  MeltdownGuard,
  addReactionToStore,
  buildCloudTranscript,
  composeCloudSystemPrompt,
  isHeavy,
  splitReactionDirective,
} from "./lib/cloud_guards.mjs";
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
    this.guildEmojis = [
      { id: "555000000000000001", name: "pepe_ok", available: true, animated: false, roles: [] },
      { id: "555000000000000002", name: "anim_no", available: true, animated: true, roles: [] },
      { id: "555000000000000003", name: "role_no", available: true, animated: false, roles: ["123"] },
    ];

    this.server = http.createServer((req, res) => this._handleHttp(req, res));
    this.server.on("upgrade", (req, socket) => this._handleUpgrade(req, socket));
  }

  async listen() {
    await new Promise((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const { port } = this.server.address();
    this.port = port;
    this.apiBase = "http://127.0.0.1:" + port + "/api/v10";
    this.wsBase = "ws://127.0.0.1:" + port;
    this.wsUrl = this.wsBase + "/?v=10&encoding=json&compress=zlib-stream";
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
      const url = new URL(req.url, "http://127.0.0.1:" + this.port);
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
      if (req.method === "GET" && url.pathname === "/api/v10/guilds/700000000000000001/emojis") {
        return sendJson(200, this.guildEmojis);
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
        "Sec-WebSocket-Accept: " + accept,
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

class MockLocalLlmServer {
  constructor() {
    this.requests = [];
    this.server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        if (req.method === "GET" && req.url === "/health") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ status: "ok" }));
          return;
        }
        if (req.method === "POST" && req.url === "/v1/chat/completions") {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          this.requests.push(body);
          const joined = (body.messages || []).map((m) => m.content).join("\n");
          let reply = "12, got it.";
          if (/code word/i.test(joined) && /what was/i.test(joined)) {
            reply = "it was banana.";
          } else if (/ping @ahmedoope/i.test(joined)) {
            reply = "yo @ahmedoope";
          } else if (/say hi/i.test(joined)) {
            reply = "hi";
          } else if (/say yo/i.test(joined)) {
            reply = "yo";
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: reply }, finish_reason: "stop" }],
              usage: { prompt_tokens: 42, completion_tokens: 8 },
            })
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });
  }

  async listen() {
    await new Promise((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const { port } = this.server.address();
    this.baseUrl = "http://127.0.0.1:" + port;
  }

  async close() {
    await new Promise((resolve) => this.server.close(resolve));
  }
}

class MockCloudApiServer {
  constructor({ validKey = "TEST_AI_STUDIO_KEY" } = {}) {
    this.validKey = validKey;
    this.requests = [];
    this.rateLimitFirstFast = true;
    this.server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const key = req.headers["x-goog-api-key"];
        const url = new URL(req.url, "http://127.0.0.1");
        if (key !== this.validKey) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: 401, message: "API key not valid." } }));
          return;
        }
        if (req.method === "GET" && url.pathname === "/v1beta/models") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ models: [{ name: "models/gemini-3.5-flash-lite" }] }));
          return;
        }
        const m = url.pathname.match(/^\/v1beta\/models\/([^:]+):generateContent$/);
        if (req.method === "POST" && m) {
          const model = decodeURIComponent(m[1]);
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          this.requests.push({ model, headers: req.headers, body });

          if (model === "gemini-3.5-flash-lite" && this.rateLimitFirstFast) {
            this.rateLimitFirstFast = false;
            res.writeHead(429, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: 429, message: "Quota exceeded", details: [{ retryDelay: "12s" }] } }));
            return;
          }

          const userText = body?.contents?.[0]?.parts?.[0]?.text || "";
          let parts = [{ text: "internal reasoning", thought: true }, { text: "sounds good :pepe_ok:\nREACT: :pepe_ok:" }];
          if (/explain why rust/i.test(userText)) {
            parts = [
              { text: "deep thought", thought: true },
              { text: "rust enforces ownership at compile time so memory bugs get caught before runtime." },
            ];
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              candidates: [{ content: { parts }, finishReason: "STOP" }],
              usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 18, thoughtsTokenCount: 12 },
            })
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });
  }

  async listen() {
    await new Promise((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const { port } = this.server.address();
    this.apiBase = "http://127.0.0.1:" + port + "/v1beta";
  }

  async close() {
    await new Promise((resolve) => this.server.close(resolve));
  }
}

async function waitFor(fn, timeoutMs = 25000, label = "condition") {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Timed out waiting for " + label + " after " + timeoutMs + "ms");
}

async function isLocalLlmLive() {
  try {
    const res = await fetch("http://127.0.0.1:18080/health", { signal: AbortSignal.timeout(1200) });
    return res.ok;
  } catch {
    return false;
  }
}

async function run() {
  const fakeUserId = "900000000000000001";
  const fakeToken = Buffer.from(fakeUserId).toString("base64") + ".XFAKE0.SIGNATURE_FOR_LOCAL_TEST_ONLY";
  assert.equal(getUserIdFromToken(fakeToken), fakeUserId, "token userId decode");

  // 1. Local LLM client payload & <think> stripping
  const testLlm = new LocalLlmClient({ baseUrl: "http://127.0.0.1:18080", model: "dark-roast-9b", maxTokens: 110 });
  const payload = testLlm.buildPayload([{ role: "user", content: "hi" }]);
  assert.deepEqual(payload.chat_template_kwargs, { enable_thinking: false }, "enable_thinking=false required");
  assert.equal(payload.max_tokens, 110, "tight max_tokens");
  assert.equal(stripThinkTags("<think>secret</think>actual reply"), "actual reply", "paired think strip");
  assert.equal(stripThinkTags("leaked reasoning</think>clean reply"), "clean reply", "orphan closing think strip");
  assert.equal(stripThinkTags("ok <think>unterminated"), "ok", "unclosed think strip");

  // 2. Cloud client unit checks (native v1beta payload, safety=OFF, Gemma folding, thought stripping)
  assert.deepEqual(parseModelSpec("gemini-3.6-flash:LOW"), { model: "gemini-3.6-flash", thinkingLevel: "LOW" });
  const gemBody = buildGenerateContentBody(
    [{ role: "system", content: "SYS" }, { role: "user", content: "hi" }],
    { model: "gemini-3.6-flash", thinkingLevel: "LOW", maxOutputTokens: 200 }
  );
  assert.deepEqual(gemBody.safetySettings, SAFETY_SETTINGS_OFF, "native safetySettings=OFF");
  assert.equal(gemBody.generationConfig.thinkingConfig.thinkingLevel, "LOW");
  assert.equal(gemBody.generationConfig.maxOutputTokens, 512, "thinking > MINIMAL enforces >=512 maxOutputTokens");
  assert.equal(gemBody.systemInstruction.parts[0].text, "SYS");

  const gemmaBody = buildGenerateContentBody(
    [{ role: "system", content: "SYS" }, { role: "user", content: "hi" }],
    { model: "gemma-4-31b-it", thinkingLevel: "MINIMAL", maxOutputTokens: 512 }
  );
  assert.equal(gemmaBody.systemInstruction, undefined, "Gemma folds systemInstruction into user turn");
  assert.ok(gemmaBody.contents[0].parts[0].text.startsWith("SYS\n\nhi"));

  const ext = extractVisibleText({
    candidates: [{
      finishReason: "STOP",
      content: { parts: [{ text: "secret", thought: true }, { text: "<thought>x</thought>hello" }] },
    }],
  });
  assert.equal(ext.text, "hello", "thought parts stripped cleanly");
  assert.equal(ext.thoughtParts, 1);
  assert.equal(cooldownMsForStatus(429, '{"retryDelay":"15s"}'), 15000);
  assert.equal(cooldownMsForStatus(404, ""), 21600000);

  // 3. Cloud guards & transcript unit checks
  const cloudStore = new ChannelContextStore();
  const now = Date.now();
  cloudStore.record("cc1", { id: "cm1", role: "user", author: "alice", text: "explain why rust avoids data races", ts: now - 5000 });
  cloudStore.record("cc1", { id: "cm2", role: "assistant", text: "ownership rules", replyToId: "cm1", ts: now - 4000 });
  cloudStore.record("cc1", { id: "cm3", role: "user", author: "bob", text: "really?", replyToId: "cm2", ts: now });
  addReactionToStore(cloudStore, "cc1", "cm2", { name: "pepe_ok", id: "555" }, 2);
  assert.equal(isHeavy(cloudStore, "cc1", "cm3"), true, "isHeavy follows reply chain");

  const sysCloud = composeCloudSystemPrompt({ persona: "regular", selfHandle: "self_user", ownerHandle: "vicezedo" });
  assert.ok(sysCloud.includes("@self_user") && sysCloud.includes("@vicezedo"));
  const transcript = buildCloudTranscript(cloudStore, "cc1", sysCloud, { targetMessageId: "cm3", emojiNames: ["pepe_ok"], now });
  assert.equal(transcript.length, 2);
  assert.ok(transcript[1].content.includes("#2 YOU (reply to #1): ownership rules [reactions: :pepe_ok: x2]"));
  assert.ok(transcript[1].content.includes("Server emojis: :pepe_ok:"));

  const eg = new EmojiGuard();
  eg.load("g1", [
    { id: "1", name: "pepe_ok", available: true, animated: false, roles: [] },
    { id: "2", name: "anim", available: true, animated: true, roles: [] },
  ]);
  assert.equal(eg.render("nice :pepe_ok: :pepe_ok: :anim:", "g1", "c1"), "nice <:pepe_ok:1>", "max 1 valid non-Nitro emoji");
  assert.equal(eg.render("second :pepe_ok:", "g1", "c1"), "second", "alternating emoji cooldown");
  assert.deepEqual(splitReactionDirective("cool\nREACT: :pepe_ok:"), { text: "cool", react: ":pepe_ok:" });

  const mg = new MeltdownGuard({ userMax: 2, perMinute: 5, mentions: 2 });
  assert.equal(mg.clean("same loop same loop same loop same loop same loop"), "", "loop blocked");
  assert.equal(mg.capMentions("<@1> <@2> <@3>"), "<@1> <@2>", "mention cap enforced");
  mg.count("c1", "u1", now);
  mg.count("c1", "u1", now);
  assert.equal(mg.blockReason("c1", "u1", now), "user_paused", "user burst guard");

  // 4. Reply-chain-first local memory checks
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
      id: "m" + i,
      role: "user",
      author: "chatter" + i,
      text: "unrelated spam " + i,
      ts: now - (15 - i) * 5000,
    });
  }
  ctxStore.record("c1", { id: "m13", role: "user", author: "alice", text: "what number did i say?", replyToId: "m2", ts: now });
  const chainPrompt = ctxStore.buildPromptMessages("c1", "STATIC_SYS", { targetMessageId: "m13", now });
  assert.equal(chainPrompt.length, 4);
  assert.ok(chainPrompt[1].content.includes("@alice: my favorite number is 42"));
  assert.equal(chainPrompt[1].content.includes("unrelated spam"), false);

  // 5. Handle / mention / bot-prefix / split checks
  assert.equal(resolveAuthorHandle({ author: { username: "wayin_99", global_name: "the only way in" } }), "wayin_99");
  assert.equal(
    normalizeDiscordText(
      "hey <@900000000000000001> <:pepe_ok:555> check <@444> https://cdn.discordapp.com/attachments/1/2/a.png",
      { mentions: [{ id: "444", username: "wayin_99", global_name: "the only way in" }] },
      fakeUserId
    ),
    "hey check @wayin_99 [media]"
  );
  assert.equal(
    stripEchoedSpeakerPrefix("Message to you: (vicezedo) @vicezedo: hello", { authorNames: ["vicezedo"], selfNames: ["larp1ss0"] }),
    "hello"
  );
  ctxStore.rememberUser("c1", { id: "111", username: "vicezedo", global_name: "vicezedo" });
  ctxStore.rememberUser("c1", { id: "222", username: "maksim_algo", global_name: "Максим о алго" });
  assert.equal(
    resolveOutgoingMentions("@ vicezedo: yo @ Максим о алго, @everyone and <@&999>", ctxStore.getParticipants("c1"), { skipUserId: "111" }),
    "yo <@222>, @\u200beveryone and"
  );
  let rejectedBot = false;
  try { loadConfig("/nonexistent/.env", { DISCORD_TOKEN: "Bot abc.def.ghi" }); } catch (e) { rejectedBot = e.message.includes("user account mode"); }
  assert.equal(rejectedBot, true);
  assert.equal(splitMessage("word ".repeat(600), 2000).length, 2);

  // 6. Local backend integration (live NPU if running, else local mock OpenAI server)
  const liveLocal = await isLocalLlmLive();
  const mockLocalLlm = liveLocal ? null : new MockLocalLlmServer();
  if (mockLocalLlm) await mockLocalLlm.listen();
  const localBaseUrl = liveLocal ? "http://127.0.0.1:18080" : mockLocalLlm.baseUrl;

  const mock = new MockDiscordServer();
  await mock.listen();
  mock.onClientOp = async (conn, msg) => {
    if (msg.op === 2) {
      await conn.sendCompressed({
        op: 0, t: "READY", s: 1,
        d: { session_id: "sess_test_123", resume_gateway_url: mock.wsBase, user: { id: fakeUserId, username: "self_user" } },
      });
    } else if (msg.op === 6) {
      await conn.sendCompressed({ op: 0, t: "RESUMED", s: 9, d: {} });
    } else if (msg.op === 1) {
      await conn.sendCompressed({ op: 11, d: null });
    }
  };

  const localCfg = loadConfig("/nonexistent/.env", {
    BOT_MODE: "local",
    DISCORD_TOKEN: fakeToken,
    DISCORD_CHANNELS: "800000000000000001",
    DISCORD_TRIGGER_MODE: "mention_or_reply",
    DISCORD_API_BASE: mock.apiBase,
    DISCORD_GATEWAY_URL: mock.wsUrl,
    LLM_BASE_URL: localBaseUrl,
    LLM_MODEL: "dark-roast-9b",
    LLM_MAX_TOKENS: "64",
    COOLDOWN_CHANNEL_MS: "200",
    COOLDOWN_USER_MS: "150",
    LOG_LEVEL: "warn",
  });

  const localBridge = new DiscordLlmBridge(localCfg);
  await localBridge.start();
  await waitFor(() => mock.wsReceived.some((m) => m.op === 14), 5000, "local OP 14");
  assert.equal(mock.restHits.some((h) => h.path.includes("/emojis")), false, "local mode must NEVER scrape guild emojis");
  const sysPromptBefore = localBridge.systemPrompt;
  assert.equal(sysPromptBefore.includes("@self_user"), false, "local static prompt unchanged");

  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 2,
    d: {
      id: "100000000000000012",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: "<@" + fakeUserId + "> remember the code word banana and tell me 7 + 5",
      author: { id: "900000000000000002", username: "alice", global_name: "the only way in" },
      mentions: [{ id: fakeUserId, username: "self_user" }],
    },
  });
  await waitFor(() => mock.postedMessages.length >= 1, 25000, "local reply 1");
  const postedA = mock.postedMessages[0];
  assert.equal(mock.reactionsAdded.length, 0, "local mode zero reactions");

  await new Promise((r) => setTimeout(r, 250));
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 3,
    d: {
      id: "100000000000000030",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: "what was the code word i told you?",
      message_reference: { message_id: postedA.id },
      author: { id: "900000000000000002", username: "alice", global_name: "the only way in" },
    },
  });
  await waitFor(() => mock.postedMessages.length >= 2, 25000, "local reply 2");
  assert.ok(mock.postedMessages[1].content.toLowerCase().includes("banana"), "local reply-chain recall");

  // AutoMod & deleted target silent handling
  await new Promise((r) => setTimeout(r, 250));
  mock.autoModBlockNext = true;
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 4,
    d: {
      id: "100000000000000031",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: "<@" + fakeUserId + "> say hi",
      author: { id: "900000000000000002", username: "alice" },
      mentions: [{ id: fakeUserId, username: "self_user" }],
    },
  });
  await waitFor(() => mock.autoModHits >= 1, 25000, "local AutoMod hit");
  assert.equal(mock.postedMessages.length, 2, "AutoMod silent");

  // OP 7 RECONNECT -> OP 6 RESUME
  await mock.activeConn.sendCompressed({ op: 7, d: null });
  await waitFor(() => mock.wsReceived.some((m) => m.op === 6 && m.d?.session_id === "sess_test_123"), 8000, "OP 6 RESUME");

  localBridge.stop();
  if (mockLocalLlm) await mockLocalLlm.close();

  // 7. Cloud backend E2E integration (native v1beta mock + Discord mock)
  const mockCloud = new MockCloudApiServer({ validKey: "TEST_AI_STUDIO_KEY" });
  await mockCloud.listen();

  // Fast-fail on invalid API key
  const badClient = new CloudLlmClient({
    apiBase: mockCloud.apiBase,
    apiKey: "BAD_KEY",
    models: { fast: ["gemini-3.5-flash-lite:MINIMAL"], smart: [], last: [] },
  });
  let badKeyFailed = false;
  try { await badClient.chat([{ role: "user", content: "hi" }]); } catch (e) { badKeyFailed = e.message.includes("invalid"); }
  assert.equal(badKeyFailed, true, "cloud 401 fast-fail");

  const cloudDiscord = new MockDiscordServer();
  cloudDiscord.rateLimitOnce = false;
  await cloudDiscord.listen();
  cloudDiscord.onClientOp = async (conn, msg) => {
    if (msg.op === 2) {
      await conn.sendCompressed({
        op: 0, t: "READY", s: 1,
        d: { session_id: "sess_cloud_1", resume_gateway_url: cloudDiscord.wsBase, user: { id: fakeUserId, username: "self_user" } },
      });
    } else if (msg.op === 1) {
      await conn.sendCompressed({ op: 11, d: null });
    }
  };

  const cloudCfg = loadConfig("/nonexistent/.env", {
    BOT_MODE: "cloud",
    DISCORD_TOKEN: fakeToken,
    DISCORD_CHANNELS: "800000000000000001",
    DISCORD_TRIGGER_MODE: "mention_or_reply",
    DISCORD_API_BASE: cloudDiscord.apiBase,
    DISCORD_GATEWAY_URL: cloudDiscord.wsUrl,
    CLOUD_API_BASE: mockCloud.apiBase,
    GEMINI_API_KEY: "TEST_AI_STUDIO_KEY",
    CLOUD_OWNER_HANDLE: "vicezedo",
    CLOUD_COOLDOWN_CHANNEL_MS: "100",
    CLOUD_COOLDOWN_USER_MS: "100",
    THERMAL_GUARD_ENABLED: "true",
    THERMAL_BATT_MAX_C: "1.0", // intentionally impossible to prove cloud mode skips NPU thermal gate
    LOG_LEVEL: "warn",
  });

  const cloudBridge = new DiscordLlmBridge(cloudCfg);
  await cloudBridge.start();
  await waitFor(() => cloudDiscord.wsReceived.some((m) => m.op === 14), 5000, "cloud OP 14");
  assert.ok(cloudDiscord.restHits.some((h) => h.path.includes("/emojis")), "cloud mode loads guild emojis");
  assert.ok(cloudBridge.systemPrompt.includes("@self_user") && cloudBridge.systemPrompt.includes("@vicezedo"));

  // Casual turn: hits 429 on gemini-3.5-flash-lite -> falls back to gemini-3.1-flash-lite, strips thought part, renders emoji + reaction
  await cloudDiscord.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 2,
    d: {
      id: "300000000000000001",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: "<@" + fakeUserId + "> yo hows it going",
      author: { id: "900000000000000002", username: "alice" },
      mentions: [{ id: fakeUserId, username: "self_user" }],
    },
  });
  await waitFor(() => cloudDiscord.postedMessages.length >= 1 && cloudDiscord.reactionsAdded.length >= 1, 10000, "cloud casual reply + reaction");
  assert.equal(cloudDiscord.postedMessages[0].content, "sounds good <:pepe_ok:555000000000000001>");
  assert.equal(cloudDiscord.reactionsAdded[0].emoji, "pepe_ok:555000000000000001");
  assert.equal(mockCloud.requests.length, 2, "429 fallback tried 2 models");
  assert.equal(mockCloud.requests[0].model, "gemini-3.5-flash-lite");
  assert.equal(mockCloud.requests[1].model, "gemini-3.1-flash-lite");
  assert.equal(mockCloud.requests[1].body.generationConfig.thinkingConfig.thinkingLevel, "MINIMAL");
  assert.deepEqual(mockCloud.requests[1].body.safetySettings, SAFETY_SETTINGS_OFF);

  // Heavy turn: routes to smart ladder (gemini-3.6-flash:LOW)
  await new Promise((r) => setTimeout(r, 150));
  await cloudDiscord.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 3,
    d: {
      id: "300000000000000002",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: "<@" + fakeUserId + "> explain why rust avoids data races",
      author: { id: "900000000000000003", username: "vicezedo" },
      mentions: [{ id: fakeUserId, username: "self_user" }],
    },
  });
  await waitFor(() => cloudDiscord.postedMessages.length >= 2, 10000, "cloud heavy reply");
  const heavyReq = mockCloud.requests[mockCloud.requests.length - 1];
  assert.equal(heavyReq.model, "gemini-3.6-flash");
  assert.equal(heavyReq.body.generationConfig.thinkingConfig.thinkingLevel, "LOW");
  assert.ok(cloudDiscord.postedMessages[1].content.includes("ownership"));

  cloudBridge.stop();
  await cloudDiscord.close();
  await mockCloud.close();

  // 8. Thermal gate & fatal 4004 stop
  const okCheck = checkThermalGate({ enabled: true, battMaxC: 90.0, skinMaxC: 90.0, npuMaxC: 110.0 });
  assert.equal(okCheck.ok, true);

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
    local_backend_source: liveLocal ? "live_npu" : "mock_openai",
    local_zero_emoji_and_zero_reactions: true,
    local_reply_chain_and_silent_automod: true,
    cloud_native_v1beta_safety_off_and_thought_strip: true,
    cloud_429_fallback_and_401_fast_fail: true,
    cloud_heavy_router_and_emoji_reaction_guards: true,
    cloud_skips_npu_thermal_gate: true,
    op6_resume_and_fatal_4004: true,
    thermals_c: okCheck.temps,
  }, null, 2));
}

run().catch((err) => {
  console.error("VERIFY_FAILED:", err);
  process.exit(1);
});
