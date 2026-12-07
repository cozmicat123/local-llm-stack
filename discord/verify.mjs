#!/usr/bin/env node
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import zlib from "node:zlib";
import { loadConfig, getUserIdFromToken } from "./lib/config.mjs";
import { DiscordApiClient, splitMessage } from "./lib/api.mjs";
import { DiscordGatewayClient } from "./lib/gateway.mjs";
import { checkThermalGate } from "./lib/thermal.mjs";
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
    this.wsHeaders = [];
    this.wsReceived = [];
    this.sockets = new Set();
    this.rateLimitOnce = true;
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
          xDiscordLocale: req.headers["x-discord-locale"],
          xDiscordTimezone: req.headers["x-discord-timezone"],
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
        return sendJson(200, [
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
      if (req.method === "POST" && url.pathname === "/api/v10/channels/800000000000000001/messages") {
        if (this.rateLimitOnce) {
          this.rateLimitOnce = false;
          return sendJson(429, { retry_after: 0.15, message: "rate limited" }, { "Retry-After": "0.15" });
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
          // Split across 2 frames intentionally to prove rolling 00 00 FF FF tail works across chunks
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

    // Send OP 10 HELLO immediately on upgrade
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

  // 1. Verify Bot prefix rejection in user-account mode
  let rejectedBot = false;
  try {
    loadConfig("/nonexistent/.env", { DISCORD_TOKEN: "Bot abc.def.ghi" });
  } catch (e) {
    rejectedBot = e.message.includes("user account mode");
  }
  assert.equal(rejectedBot, true, "must reject Bot-prefixed token");

  // 2. Verify message splitting <= 2000 chars
  const chunks = splitMessage("word ".repeat(600), 2000);
  assert.ok(chunks.length === 2 && chunks.every((c) => c.length <= 2000), "splitMessage <= 2000");

  // 3. Spin up local RFC 6455 zlib-stream + REST v10 mock server
  const mock = new MockDiscordServer();
  await mock.listen();

  mock.onClientOp = async (conn, msg) => {
    if (msg.op === 2) {
      await conn.sendCompressed({
        op: 0,
        t: "READY",
        s: 1,
        d: {
          session_id: "sess_test_123",
          resume_gateway_url: mock.wsBase,
          user: { id: fakeUserId, username: "self_user" },
        },
      });
    } else if (msg.op === 6) {
      await conn.sendCompressed({
        op: 0,
        t: "RESUMED",
        s: 5,
        d: {},
      });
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
    COOLDOWN_CHANNEL_MS: "4000",
    COOLDOWN_USER_MS: "2000",
    LOG_LEVEL: "info",
  });

  const bridge = new DiscordLlmBridge(cfg);
  await bridge.start();

  // Wait for OP 2 IDENTIFY + READY + OP 14 GUILD_SUBSCRIBE
  await waitFor(
    () => mock.wsReceived.some((m) => m.op === 14 && m.d?.guild_id === "700000000000000001"),
    5000,
    "OP 14 guild subscribe"
  );

  const identify = mock.wsReceived.find((m) => m.op === 2);
  assert.equal(identify.d.capabilities, 1734653, "CAPABILITIES must match Aegires");
  assert.equal(identify.d.properties.browser, "Discord Android", "Android identify props");
  assert.equal(identify.d.properties.client_build_number, 347012, "client_build_number");
  assert.equal(mock.wsHeaders[0].userAgent, "Discord-Android/347012", "WS User-Agent");
  assert.ok(mock.wsHeaders[0].xSuperProperties.length > 50, "WS X-Super-Properties");

  const xsp = JSON.parse(Buffer.from(mock.wsHeaders[0].xSuperProperties, "base64").toString("utf8"));
  assert.equal(xsp.os, "Android");
  assert.equal(xsp.client_version, "347.12");

  const sub = mock.wsReceived.find((m) => m.op === 14);
  assert.deepEqual(sub.d.channels["800000000000000001"], [[0, 99]], "OP 14 channel range");

  // 4. Send E2EE ciphertext + non-mention + self message (none should trigger LLM)
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 2,
    d: {
      id: "100000000000000010",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: "AEG1:secret_payload_ignore_me",
      author: { id: "900000000000000002", username: "alice" },
      mentions: [{ id: fakeUserId, username: "self_user" }],
    },
  });
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 3,
    d: {
      id: "100000000000000011",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: "Just casual chat without mentioning the account",
      author: { id: "900000000000000002", username: "alice", global_name: "Alice" },
      mentions: [],
    },
  });

  // 5. Send real mention -> should trigger LIVE local LLM on 127.0.0.1:18080, retry past 429, and post reply!
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 4,
    d: {
      id: "100000000000000012",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: `<@${fakeUserId}> Say hi in one short sentence and mention what 7 + 5 equals.`,
      author: { id: "900000000000000002", username: "alice", global_name: "Alice" },
      mentions: [{ id: fakeUserId, username: "self_user" }],
    },
  });

  await waitFor(() => mock.postedMessages.length >= 1, 25000, "live LLM reply posted to Discord REST");
  const posted = mock.postedMessages[0];
  assert.ok(posted.content && posted.content.length > 0, "non-empty LLM reply");
  assert.equal(posted.content.includes("<think>"), false, "no <think> leak");
  assert.deepEqual(posted.message_reference, {
    message_id: "100000000000000012",
    channel_id: "800000000000000001",
    guild_id: "700000000000000001",
  }, "reply message_reference");

  const postHits = mock.restHits.filter((h) => h.method === "POST" && h.path.endsWith("/messages"));
  assert.equal(postHits.length, 2, "429 Retry-After should retry once then succeed");
  assert.equal(postHits[0].headers.authorization, fakeToken, "raw user token header (no Bot prefix)");

  // 6. Test OP 7 RECONNECT -> OP 6 RESUME flow
  await mock.activeConn.sendCompressed({ op: 7, d: null });
  await waitFor(
    () => mock.wsReceived.some((m) => m.op === 6 && m.d?.session_id === "sess_test_123" && m.d?.seq === 4),
    8000,
    "OP 6 RESUME after OP 7 reconnect"
  );

  // 7. Test cooldown skips immediate follow-up
  await mock.activeConn.sendCompressed({
    op: 0, t: "MESSAGE_CREATE", s: 6,
    d: {
      id: "100000000000000013",
      channel_id: "800000000000000001",
      guild_id: "700000000000000001",
      content: `<@${fakeUserId}> immediate spam message`,
      author: { id: "900000000000000002", username: "alice" },
      mentions: [{ id: fakeUserId, username: "self_user" }],
    },
  });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(mock.postedMessages.length, 1, "channel cooldown must block immediate second reply");

  // 8. Test thermal gate unit check
  const hotCheck = checkThermalGate({ enabled: true, battMaxC: 1.0, skinMaxC: 47.0, npuMaxC: 82.0 });
  assert.equal(hotCheck.ok, false, "thermal gate trips above threshold");
  const okCheck = checkThermalGate({ enabled: true, battMaxC: 90.0, skinMaxC: 90.0, npuMaxC: 110.0 });
  assert.equal(okCheck.ok, true, "thermal gate passes below threshold");

  bridge.stop();

  // 9. Test fatal close code 4004 stops reconnection
  let fatalSeen = false;
  const gwFatal = new DiscordGatewayClient(fakeToken, { url: mock.wsUrl });
  gwFatal.on("disconnected", ({ fatal }) => {
    if (fatal) fatalSeen = true;
  });
  mock.onClientOp = (conn, msg) => {
    if (msg.op === 2) conn.sendClose(4004, "Authentication failed");
  };
  gwFatal.connect();
  await waitFor(() => fatalSeen, 5000, "fatal 4004 close");
  assert.equal(gwFatal.shouldConnect, false, "fatal close must disable reconnect");
  gwFatal.shutdown();

  await mock.close();

  console.log("VERIFY_SUMMARY:", JSON.stringify({
    status: "PASS",
    ws_connections: mock.connCount,
    rest_requests: mock.restHits.length,
    rate_limit_429_retried: postHits.length === 2,
    identify_capabilities: identify.d.capabilities,
    op14_channels: Object.keys(sub.d.channels),
    op6_resume_verified: true,
    fatal_4004_verified: fatalSeen,
    cooldown_verified: true,
    thermal_gate_verified: true,
    live_llm_reply: posted.content,
    thermals_c: okCheck.temps,
  }, null, 2));
}

run().catch((err) => {
  console.error("VERIFY_FAILED:", err);
  process.exit(1);
});
