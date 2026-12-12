#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadConfig, maskToken } from "./lib/config.mjs";
import { LocalBackend } from "./lib/local_backend.mjs";
import { CloudBackend } from "./lib/cloud_backend.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUN_DIR = path.join(__dirname, ".run");
const PID_FILE = path.join(RUN_DIR, "discord.pid");
const MODE_RUN_FILE = path.join(RUN_DIR, "discord.mode");
const LOG_FILE = path.join(RUN_DIR, "discord.log");
const LOG_PREV_FILE = path.join(RUN_DIR, "discord.log.1");
const BOT_SCRIPT = path.join(__dirname, "bot.mjs");
const MAX_LOG_BYTES = 2 * 1024 * 1024;

function ensureRunDir() {
  fs.mkdirSync(RUN_DIR, { recursive: true });
}

function rotateLogIfNeeded() {
  try {
    const st = fs.statSync(LOG_FILE);
    if (st.size >= MAX_LOG_BYTES) {
      try { fs.unlinkSync(LOG_PREV_FILE); } catch {}
      fs.renameSync(LOG_FILE, LOG_PREV_FILE);
    }
  } catch {}
}

function readPid() {
  try {
    const p = Number.parseInt(fs.readFileSync(PID_FILE, "utf8").trim(), 10);
    return Number.isFinite(p) ? p : null;
  } catch {
    return null;
  }
}

function readRunningMode() {
  try {
    const m = fs.readFileSync(MODE_RUN_FILE, "utf8").trim();
    return m === "local" || m === "cloud" ? m : null;
  } catch {
    return null;
  }
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const cmdline = fs.readFileSync("/proc/" + pid + "/cmdline", "utf8").replace(/\0/g, " ");
    return cmdline.includes("bot.mjs");
  } catch {
    return true;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function makeBackend(cfg) {
  return cfg.backend === "cloud" ? new CloudBackend(cfg) : new LocalBackend(cfg);
}

async function cmdStart() {
  ensureRunDir();
  rotateLogIfNeeded();
  const existing = readPid();
  if (isAlive(existing)) {
    const m = readRunningMode() || "unknown";
    console.log("Already running (mode=" + m + ", pid=" + existing + ")");
    return 0;
  }
  const cfg = loadConfig();
  if (!cfg.token) {
    console.error("ERROR: DISCORD_TOKEN missing in discord/.env");
    return 2;
  }
  if (cfg.channels.length === 0) {
    console.error("ERROR: DISCORD_CHANNELS missing in discord/.env");
    return 2;
  }
  if (cfg.backend === "cloud" && !cfg.cloud.apiKey) {
    console.error("ERROR: No Google AI Studio API key configured (run: bot key add default)");
    return 2;
  }

  const backend = makeBackend(cfg);
  try {
    const h = await backend.health();
    if (!h.ok) {
      console.error("ERROR: " + cfg.backend + " backend unhealthy (HTTP " + h.status + "): " + String(h.body || ""));
      return 1;
    }
  } catch (err) {
    console.error("ERROR: Cannot reach " + cfg.backend + " backend: " + err.message);
    if (cfg.backend === "local") {
      console.error("Start the standalone LLM server first: python3 llm/llmctl.py start");
    }
    return 1;
  }

  const outFd = fs.openSync(LOG_FILE, "a");
  const child = spawn(process.execPath, [BOT_SCRIPT], {
    cwd: __dirname,
    env: { ...process.env, BOT_MODE: cfg.backend },
    detached: true,
    stdio: ["ignore", outFd, outFd],
  });
  child.unref();
  fs.closeSync(outFd);
  fs.writeFileSync(PID_FILE, child.pid + "\n", "utf8");
  fs.writeFileSync(MODE_RUN_FILE, cfg.backend + "\n", "utf8");

  await sleep(600);
  if (!isAlive(child.pid)) {
    try { fs.unlinkSync(PID_FILE); } catch {}
    try { fs.unlinkSync(MODE_RUN_FILE); } catch {}
    console.error("ERROR: Discord bridge exited immediately. Check logs:");
    await cmdLogs(25);
    return 1;
  }
  console.log("Started discord bridge (mode=" + cfg.backend + ", pid=" + child.pid + ", log=" + LOG_FILE + ")");
  return 0;
}

async function cmdStop() {
  const pid = readPid();
  if (!isAlive(pid)) {
    try { fs.unlinkSync(PID_FILE); } catch {}
    try { fs.unlinkSync(MODE_RUN_FILE); } catch {}
    console.log("Not running.");
    return 0;
  }
  process.kill(pid, "SIGTERM");
  for (let i = 0; i < 30; i++) {
    if (!isAlive(pid)) break;
    await sleep(100);
  }
  if (isAlive(pid)) {
    process.kill(pid, "SIGKILL");
  }
  try { fs.unlinkSync(PID_FILE); } catch {}
  try { fs.unlinkSync(MODE_RUN_FILE); } catch {}
  console.log("Stopped discord bridge (pid=" + pid + ")");
  return 0;
}

async function cmdStatus() {
  const pid = readPid();
  const alive = isAlive(pid);
  const runningMode = alive ? readRunningMode() : null;
  const overrides = runningMode && !process.env.BOT_MODE ? { BOT_MODE: runningMode } : {};
  const cfg = loadConfig(undefined, overrides);
  const backend = makeBackend(cfg);

  let health = { ok: false, status: 0, body: "unreachable" };
  try {
    health = await backend.health();
  } catch (err) {
    health = { ok: false, status: 0, body: err.message };
  }

  const base = {
    running: alive,
    pid: alive ? pid : null,
    configured_mode: loadConfig().backend,
    active_mode: cfg.backend,
    token: maskToken(cfg.token),
    channels: cfg.channels,
    trigger_mode: cfg.triggerMode,
    dry_run: cfg.dryRun,
    ...backend.statusSummary(health),
  };
  console.log(JSON.stringify(base, null, 2));
  return 0;
}

async function cmdLogs(lines = 40) {
  if (!fs.existsSync(LOG_FILE)) {
    console.log("No log file yet.");
    return 0;
  }
  const content = fs.readFileSync(LOG_FILE, "utf8").split(/\r?\n/);
  console.log(content.slice(-lines).join("\n"));
  return 0;
}

const cmd = process.argv[2] || "status";
let code = 0;
if (cmd === "start") code = await cmdStart();
else if (cmd === "stop") code = await cmdStop();
else if (cmd === "restart") {
  await cmdStop();
  code = await cmdStart();
} else if (cmd === "status") code = await cmdStatus();
else if (cmd === "logs") code = await cmdLogs(Number.parseInt(process.argv[3] || "40", 10) || 40);
else {
  console.error("Usage: node discord/discordctl.mjs <start|stop|restart|status|logs>");
  code = 2;
}
process.exit(code);
