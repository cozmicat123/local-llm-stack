#!/data/data/com.termux/files/usr/bin/env python3
"""Lifecycle & health controller for standalone llama.cpp Hexagon HTP0 daemon."""
import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

LLM_DIR = Path(__file__).resolve().parent
MANIFEST = json.loads((LLM_DIR / "manifest.json").read_text())
RUNTIME_DIR = LLM_DIR / ".runtime"
MODEL_DIR = LLM_DIR / ".models"
RUN_DIR = LLM_DIR / ".run"
LOCAL_CFG = LLM_DIR / "local.json"

THERMAL_ZONES = (
    ("batt", 107),
    ("shellB", 60),
    ("skin", 63),
    ("cpu0", 10),
    ("npu0", 30),
)


def load_config() -> dict:
    cfg = dict(MANIFEST["defaults"])
    if LOCAL_CFG.is_file():
        cfg.update(json.loads(LOCAL_CFG.read_text()))

    env_map = {
        "LLM_HOST": ("host", str),
        "LLM_PORT": ("port", int),
        "LLM_DEVICES": ("devices", str),
        "LLM_SPLIT_MODE": ("split_mode", str),
        "LLM_POWER_MODE": ("power_mode", str),
        "LLM_THREADS": ("threads", int),
        "LLM_CTX": ("ctx", int),
        "LLM_PARALLEL": ("parallel", int),
        "LLM_TEMP": ("temp", float),
        "LLM_TOP_P": ("top_p", float),
        "LLM_TOP_K": ("top_k", int),
        "LLM_MIN_P": ("min_p", float),
        "LLM_REPEAT_PENALTY": ("repeat_penalty", float),
        "LLM_PRESENCE_PENALTY": ("presence_penalty", float),
        "LLM_REASONING": ("reasoning", str),
        "LLM_REASONING_BUDGET": ("reasoning_budget", int),
        "LLM_START_TIMEOUT": ("start_timeout", int),
        "LLM_WAKELOCK": ("wakelock", lambda v: v.lower() in ("1", "true", "yes")),
        "LLM_ALLOW_NON_LOOPBACK": ("allow_non_loopback", lambda v: v.lower() in ("1", "true", "yes")),
    }
    for env_key, (cfg_key, conv) in env_map.items():
        if env_key in os.environ and os.environ[env_key] != "":
            cfg[cfg_key] = conv(os.environ[env_key])

    rt = MANIFEST["runtime"]
    md = MANIFEST["model"]
    cfg["rt_home"] = RUNTIME_DIR / rt["subdir"]
    cfg["bin"] = cfg["rt_home"] / "bin" / "llama-server"
    cfg["lib"] = cfg["rt_home"] / "lib"
    cfg["model_path"] = MODEL_DIR / md["filename"]
    cfg["model_alias"] = os.environ.get("LLM_MODEL_ALIAS") or md["alias"]
    cfg["pid_file"] = RUN_DIR / "llama-server.pid"
    cfg["log_file"] = RUN_DIR / "llama-server.log"
    cfg["base_url"] = f"http://{cfg['host']}:{cfg['port']}"
    return cfg


def read_pid(pid_file: Path):
    if not pid_file.is_file():
        return None
    raw = pid_file.read_text().strip()
    return int(raw) if raw.isdigit() else None


def is_running(pid_file: Path):
    pid = read_pid(pid_file)
    if pid is None:
        return None
    try:
        os.kill(pid, 0)
    except OSError:
        return None
    cmdline_path = Path(f"/proc/{pid}/cmdline")
    try:
        cmdline = cmdline_path.read_bytes().replace(b"\x00", b" ").decode("utf-8", "ignore")
    except OSError:
        return None
    return pid if "llama-server" in cmdline else None


def read_sensors() -> dict:
    out = {}
    for name, zone in THERMAL_ZONES:
        p = Path(f"/sys/class/thermal/thermal_zone{zone}/temp")
        try:
            out[name] = round(int(p.read_text().strip()) / 1000.0, 1)
        except OSError:
            out[name] = None
    return out


def format_sensors(sensors: dict) -> str:
    parts = [f"{k}={v:.1f}" if v is not None else f"{k}=NA" for k, v in sensors.items()]
    return "temps(C): " + " ".join(parts)


def http_get_json(url: str, timeout: float = 3.0):
    req = urllib.request.Request(url, method="GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))


def check_health(base_url: str, timeout: float = 3.0):
    try:
        code, body = http_get_json(f"{base_url}/health", timeout=timeout)
        return code == 200 and body.get("status") == "ok", body
    except Exception:
        return False, None


def tail_file(path: Path, n: int) -> str:
    if not path.is_file():
        return f"(no log file yet: {path})"
    lines = path.read_text(errors="replace").splitlines()
    return "\n".join(lines[-n:])


def cmd_start(cfg: dict) -> int:
    if not cfg["allow_non_loopback"] and cfg["host"] not in ("127.0.0.1", "::1", "localhost"):
        print(f"ERROR: refusing non-loopback host {cfg['host']} (set allow_non_loopback=true to override)", file=sys.stderr)
        return 2

    if not os.access(cfg["bin"], os.X_OK) or not cfg["model_path"].is_file():
        print(f"ERROR: runtime or model missing; run {LLM_DIR / 'install.py'} first", file=sys.stderr)
        return 1

    RUN_DIR.mkdir(parents=True, exist_ok=True)
    pid = is_running(cfg["pid_file"])
    if pid is not None:
        ok, _ = check_health(cfg["base_url"])
        if ok:
            print(f"OK: llama-server already running (pid={pid}, url={cfg['base_url']})")
            return 0
        print(f"WARN: pid={pid} running but /health failing; run restart", file=sys.stderr)
        return 1

    cfg["pid_file"].unlink(missing_ok=True)
    if cfg["log_file"].is_file():
        cfg["log_file"].replace(cfg["log_file"].with_name(cfg["log_file"].name + ".prev"))

    if cfg["wakelock"] and shutil.which("termux-wake-lock"):
        subprocess.run(["termux-wake-lock"], check=False)

    env = os.environ.copy()
    lib = str(cfg["lib"])
    prev_ld = env.get("LD_LIBRARY_PATH", "")
    env["LD_LIBRARY_PATH"] = f"{lib}:/vendor/lib64" + (f":{prev_ld}" if prev_ld else "")
    env["ADSP_LIBRARY_PATH"] = f"{lib};/vendor/lib/rfsa/adsp;/system/lib/rfsa/adsp"
    devices = str(cfg.get("devices") or "HTP0")
    split_mode = str(cfg.get("split_mode") or "").strip()
    env["GGML_HEXAGON_DEVICES"] = devices
    env["GGML_HEXAGON_POWER_MODE"] = str(cfg["power_mode"])
    env["GGML_HEXAGON_OPPOLL"] = "0"
    env["GGML_HEXAGON_HOSTBUF"] = "0"

    cmd = [
        str(cfg["bin"]),
        "-m", str(cfg["model_path"]),
        "--alias", str(cfg["model_alias"]),
        "--host", str(cfg["host"]),
        "--port", str(cfg["port"]),
        "--no-webui",
        "-fit", "off",
        "-dev", devices,
        *(["-sm", split_mode] if split_mode else []),
        "-ngl", "99",
        "-lm", "none",
        "--no-host",
        "-fa", "on",
        "-t", str(cfg["threads"]),
        "-c", str(cfg["ctx"]),
        "--parallel", str(cfg["parallel"]),
        "--reasoning", str(cfg["reasoning"]),
        "--reasoning-budget", str(cfg["reasoning_budget"]),
        "--temp", str(cfg["temp"]),
        "--top-p", str(cfg["top_p"]),
        "--top-k", str(cfg["top_k"]),
        "--min-p", str(cfg.get("min_p", 0.05)),
        "--repeat-penalty", str(cfg.get("repeat_penalty", 1.0)),
        "--presence-penalty", str(cfg.get("presence_penalty", 0.5)),
    ]

    t0 = time.monotonic()
    with cfg["log_file"].open("wb") as log_fp:
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=log_fp,
            stderr=subprocess.STDOUT,
            env=env,
            start_new_session=True,
            close_fds=True,
        )
    cfg["pid_file"].write_text(f"{proc.pid}\n")

    deadline = t0 + float(cfg["start_timeout"])
    while time.monotonic() < deadline:
        rc = proc.poll()
        if rc is not None:
            print(f"ERROR: llama-server exited during startup (pid={proc.pid}, rc={rc}). Last log lines:", file=sys.stderr)
            print(tail_file(cfg["log_file"], 25), file=sys.stderr)
            cfg["pid_file"].unlink(missing_ok=True)
            return 1
        ok, _ = check_health(cfg["base_url"], timeout=1.5)
        if ok:
            dt = time.monotonic() - t0
            print(f"OK: llama-server ready in {dt:.2f}s (pid={proc.pid}, url={cfg['base_url']}, alias={cfg['model_alias']}, devices={devices}, power={cfg['power_mode']})")
            print(format_sensors(read_sensors()))
            return 0
        time.sleep(0.5)

    print(f"ERROR: llama-server did not become healthy within {cfg['start_timeout']}s (pid={proc.pid})", file=sys.stderr)
    print(tail_file(cfg["log_file"], 25), file=sys.stderr)
    return 1


def cmd_stop(cfg: dict) -> int:
    pid = is_running(cfg["pid_file"])
    if pid is None:
        cfg["pid_file"].unlink(missing_ok=True)
        print("OK: llama-server is not running")
        return 0

    try:
        os.kill(pid, signal.SIGTERM)
    except OSError:
        pass

    for _ in range(20):
        try:
            os.kill(pid, 0)
        except OSError:
            cfg["pid_file"].unlink(missing_ok=True)
            if cfg["wakelock"] and shutil.which("termux-wake-unlock"):
                subprocess.run(["termux-wake-unlock"], check=False)
            print(f"OK: stopped llama-server (pid={pid})")
            return 0
        time.sleep(0.5)

    try:
        os.kill(pid, signal.SIGKILL)
    except OSError:
        pass
    cfg["pid_file"].unlink(missing_ok=True)
    print(f"OK: force-killed llama-server (pid={pid})")
    return 0


def cmd_status(cfg: dict) -> int:
    pid = is_running(cfg["pid_file"])
    sensors = format_sensors(read_sensors())
    if pid is None:
        print("state:   STOPPED")
        print(f"url:     {cfg['base_url']}")
        print(sensors)
        return 1

    rss = "NA"
    try:
        for line in Path(f"/proc/{pid}/status").read_text().splitlines():
            if line.startswith("VmRSS:"):
                rss = line.split(":", 1)[1].strip()
                break
    except OSError:
        pass
    ok, body = check_health(cfg["base_url"])
    live_alias = cfg["model_alias"]
    if ok:
        try:
            _, mbody = http_get_json(f"{cfg['base_url']}/v1/models", timeout=2.0)
            models = mbody.get("data") or []
            if models and models[0].get("id"):
                live_alias = models[0]["id"]
        except Exception:
            pass
    print("state:   RUNNING")
    print(f"pid:     {pid}")
    print(f"rss:     {rss}")
    print(f"url:     {cfg['base_url']}")
    print(f"alias:   {live_alias}")
    print(f"devices: {cfg.get('devices', 'HTP0')}")
    print(f"power:   {cfg['power_mode']}")
    print(f"health:  {json.dumps(body) if ok else 'UNHEALTHY'}")
    print(sensors)
    return 0 if ok else 1


def cmd_health(cfg: dict) -> int:
    ok, body = check_health(cfg["base_url"])
    print(json.dumps(body if body is not None else {"status": "down"}))
    return 0 if ok else 1


def cmd_models(cfg: dict) -> int:
    try:
        _, body = http_get_json(f"{cfg['base_url']}/v1/models", timeout=5.0)
        print(json.dumps(body, indent=2))
        return 0
    except Exception as exc:
        print(f"ERROR: /v1/models failed: {exc}", file=sys.stderr)
        return 1


def cmd_chat(cfg: dict, prompt: str, max_tokens: int) -> int:
    payload = {
        "model": cfg["model_alias"],
        "messages": [{"role": "user", "content": prompt}],
        "temperature": cfg["temp"],
        "top_p": cfg["top_p"],
        "top_k": cfg["top_k"],
        "min_p": cfg.get("min_p", 0.05),
        "repeat_penalty": cfg.get("repeat_penalty", 1.0),
        "presence_penalty": cfg.get("presence_penalty", 0.5),
        "max_tokens": max_tokens,
    }
    if cfg["reasoning"] == "off":
        payload["chat_template_kwargs"] = {"enable_thinking": False}

    req = urllib.request.Request(
        f"{cfg['base_url']}/v1/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    t0 = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.URLError as exc:
        print(f"ERROR: chat request failed: {exc}", file=sys.stderr)
        return 1
    dt = time.monotonic() - t0
    msg = data["choices"][0]["message"]
    timings = data.get("timings", {})
    print(msg.get("content", ""))
    print(
        f"[wall={dt:.2f}s pp={timings.get('prompt_per_second', 0):.1f}t/s "
        f"tg={timings.get('predicted_per_second', 0):.1f}t/s "
        f"reasoning_leak={bool(msg.get('reasoning_content'))}]",
        file=sys.stderr,
    )
    return 0


def main() -> int:
    cfg = load_config()
    ap = argparse.ArgumentParser(description="Manage standalone local llama-server (HTP0).")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("start")
    sub.add_parser("stop")
    sub.add_parser("restart")
    sub.add_parser("status")
    sub.add_parser("health")
    sub.add_parser("models")
    p_chat = sub.add_parser("chat")
    p_chat.add_argument("prompt", nargs="*", default=["Reply in one short sentence confirming you are online."])
    p_chat.add_argument("--max-tokens", type=int, default=96)
    p_logs = sub.add_parser("logs")
    p_logs.add_argument("lines", nargs="?", type=int, default=40)
    args = ap.parse_args()

    if args.cmd == "start":
        return cmd_start(cfg)
    if args.cmd == "stop":
        return cmd_stop(cfg)
    if args.cmd == "restart":
        cmd_stop(cfg)
        return cmd_start(cfg)
    if args.cmd == "status":
        return cmd_status(cfg)
    if args.cmd == "health":
        return cmd_health(cfg)
    if args.cmd == "models":
        return cmd_models(cfg)
    if args.cmd == "chat":
        return cmd_chat(cfg, " ".join(args.prompt), args.max_tokens)
    if args.cmd == "logs":
        print(tail_file(cfg["log_file"], args.lines))
        return 0
    return 2


if __name__ == "__main__":
    sys.exit(main())
