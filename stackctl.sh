#!/data/data/com.termux/files/usr/bin/env bash
set -euo pipefail

SCRIPT_PATH="$(readlink -f "${BASH_SOURCE[0]}")"
REPO_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)"
LLM_CTL="$REPO_DIR/llm/llmctl.py"
DISCORD_CTL="$REPO_DIR/discord/discordctl.mjs"

discord_is_running() {
  node "$DISCORD_CTL" status 2>/dev/null | grep -q '"running": true'
}

cmd_start() {
  python3 "$LLM_CTL" start
  if discord_is_running; then
    echo "OK: discord bridge already running"
  else
    node "$DISCORD_CTL" start
  fi
}

cmd_stop() {
  node "$DISCORD_CTL" stop || true
  python3 "$LLM_CTL" stop || true
}

cmd_restart() {
  cmd_stop
  sleep 1
  cmd_start
}

cmd_status() {
  echo "=== LLM ==="
  python3 "$LLM_CTL" status || true
  echo "=== DISCORD ==="
  node "$DISCORD_CTL" status || true
}

cmd_logs() {
  local target="${1:-all}"
  local n="${2:-25}"
  case "$target" in
    llm)
      python3 "$LLM_CTL" logs "$n"
      ;;
    discord)
      node "$DISCORD_CTL" logs "$n"
      ;;
    *)
      if [[ "$target" =~ ^[0-9]+$ ]]; then
        n="$target"
      fi
      echo "=== LLM LOG (last $n) ==="
      python3 "$LLM_CTL" logs "$n" || true
      echo "=== DISCORD LOG (last $n) ==="
      node "$DISCORD_CTL" logs "$n" || true
      ;;
  esac
}

case "${1:-}" in
  start)   cmd_start ;;
  stop)    cmd_stop ;;
  restart) cmd_restart ;;
  status)  cmd_status ;;
  logs)    shift; cmd_logs "$@" ;;
  *)
    echo "Usage: $(basename "$0") {start|stop|restart|status|logs [llm|discord] [N]}"
    exit 2
    ;;
esac
