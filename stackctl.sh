#!/data/data/com.termux/files/usr/bin/env bash
set -euo pipefail

SCRIPT_PATH="$(readlink -f "${BASH_SOURCE[0]}")"
REPO_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)"
LLM_CTL="$REPO_DIR/llm/llmctl.py"
DISCORD_CTL="$REPO_DIR/discord/discordctl.mjs"
DISCORD_DIR="$REPO_DIR/discord"
MODE_FILE="$DISCORD_DIR/mode.env"
KEYS_FILE="$DISCORD_DIR/keys.env"
LEGACY_GEMINI_ENV="$DISCORD_DIR/gemini.env"
RUN_DIR="$DISCORD_DIR/.run"
WAKELOCK_MARKER="$RUN_DIR/cloud.wakelock"
MODE_RUN_FILE="$RUN_DIR/discord.mode"

ensure_run_dir() {
  mkdir -p "$RUN_DIR"
}

read_configured_mode() {
  local m="local"
  if [ -f "$MODE_FILE" ]; then
    m="$(awk -F= '/^BOT_MODE=/{val=$2} END{print val}' "$MODE_FILE" | tr -d '[:space:]"'\''' | tr '[:upper:]' '[:lower:]')"
  fi
  if [ "$m" != "local" ] && [ "$m" != "cloud" ]; then
    m="local"
  fi
  printf '%s' "$m"
}

validate_mode() {
  case "${1:-}" in
    local|cloud) return 0 ;;
    *)
      echo "ERROR: invalid mode '${1:-}' (expected: local or cloud)" >&2
      return 2
      ;;
  esac
}

validate_key_name() {
  if [[ ! "${1:-}" =~ ^[A-Za-z0-9_-]{1,32}$ ]]; then
    echo "ERROR: key name must be 1-32 chars [A-Za-z0-9_-]" >&2
    return 2
  fi
}

mask_secret() {
  local s="${1:-}"
  local len="${#s}"
  if [ "$len" -eq 0 ]; then
    printf '%s' "<unset>"
  elif [ "$len" -le 10 ]; then
    printf '%s' "***"
  else
    printf '%s...%s' "${s:0:4}" "${s: -4}"
  fi
}

migrate_legacy_key_if_needed() {
  if [ -f "$KEYS_FILE" ] && grep -q '^KEY_' "$KEYS_FILE" 2>/dev/null; then
    return 0
  fi
  if [ ! -f "$LEGACY_GEMINI_ENV" ]; then
    return 0
  fi
  local legacy_key
  legacy_key="$(awk -F= '/^LLM_API_KEY=/{sub(/^[^=]*=/,""); print; exit}' "$LEGACY_GEMINI_ENV" | tr -d '\r' | sed 's/^["'\'']//; s/["'\'']$//')"
  if [ -z "$legacy_key" ]; then
    return 0
  fi
  umask 077
  {
    echo "# Managed by: bot key (gitignored, chmod 600)"
    echo "ACTIVE_KEY=default"
    printf 'KEY_default=%s\n' "$legacy_key"
  } > "$KEYS_FILE"
  chmod 600 "$KEYS_FILE"
  echo "Migrated existing API key from discord/gemini.env into discord/keys.env as 'default'."
}

discord_is_running() {
  node "$DISCORD_CTL" status 2>/dev/null | grep -q '"running": true'
}

acquire_cloud_wakelock() {
  ensure_run_dir
  if command -v termux-wake-lock >/dev/null 2>&1; then
    termux-wake-lock || true
    touch "$WAKELOCK_MARKER"
  fi
}

release_cloud_wakelock() {
  if [ -f "$WAKELOCK_MARKER" ]; then
    if command -v termux-wake-unlock >/dev/null 2>&1; then
      termux-wake-unlock || true
    fi
    rm -f "$WAKELOCK_MARKER"
  fi
}

cmd_start() {
  local mode="${1:-$(read_configured_mode)}"
  validate_mode "$mode"

  if [ "$mode" = "cloud" ]; then
    migrate_legacy_key_if_needed
    if discord_is_running; then
      local cur="unknown"
      [ -f "$MODE_RUN_FILE" ] && cur="$(cat "$MODE_RUN_FILE")"
      if [ "$cur" = "cloud" ]; then
        echo "OK: discord bridge already running in cloud mode"
        return 0
      fi
      echo "Switching running bridge from '$cur' to 'cloud'..."
      cmd_stop
    fi
    acquire_cloud_wakelock
    if ! BOT_MODE=cloud node "$DISCORD_CTL" start; then
      release_cloud_wakelock
      return 1
    fi
    return 0
  fi

  # Local Hexagon NPU mode
  release_cloud_wakelock
  python3 "$LLM_CTL" start
  if discord_is_running; then
    local cur="unknown"
    [ -f "$MODE_RUN_FILE" ] && cur="$(cat "$MODE_RUN_FILE")"
    if [ "$cur" = "local" ]; then
      echo "OK: discord bridge already running in local mode"
      return 0
    fi
    node "$DISCORD_CTL" stop || true
  fi
  BOT_MODE=local node "$DISCORD_CTL" start
}

cmd_stop() {
  node "$DISCORD_CTL" stop || true
  python3 "$LLM_CTL" stop || true
  release_cloud_wakelock
}

cmd_restart() {
  local mode="${1:-$(read_configured_mode)}"
  validate_mode "$mode"
  cmd_stop
  sleep 1
  cmd_start "$mode"
}

cmd_mode() {
  if [ $# -eq 0 ]; then
    local cfg_mode
    cfg_mode="$(read_configured_mode)"
    echo "Configured mode: $cfg_mode"
    if [ -f "$MODE_RUN_FILE" ] && discord_is_running; then
      echo "Running mode:    $(cat "$MODE_RUN_FILE")"
    fi
    return 0
  fi
  local target="$1"
  validate_mode "$target"
  umask 077
  printf 'BOT_MODE=%s\n' "$target" > "$MODE_FILE"
  chmod 600 "$MODE_FILE"
  echo "Default mode set to: $target"
  if discord_is_running; then
    echo "Note: bot is currently running. Run 'bot restart' to apply."
  fi
}

cmd_key() {
  local sub="${1:-list}"
  shift || true
  migrate_legacy_key_if_needed

  case "$sub" in
    list)
      if [ ! -f "$KEYS_FILE" ] || ! grep -q '^KEY_' "$KEYS_FILE" 2>/dev/null; then
        echo "No cloud API keys stored yet. Run: bot key add default"
        return 0
      fi
      local active
      active="$(awk -F= '/^ACTIVE_KEY=/{print $2; exit}' "$KEYS_FILE" | tr -d '[:space:]')"
      while IFS= read -r line; do
        [[ "$line" == KEY_*=* ]] || continue
        local kname="${line%%=*}"
        kname="${kname#KEY_}"
        local kval="${line#*=}"
        local mark=" "
        [ "$kname" = "$active" ] && mark="*"
        printf '%s %-16s %s\n' "$mark" "$kname" "$(mask_secret "$kval")"
      done < "$KEYS_FILE"
      ;;
    use)
      local name="${1:-}"
      validate_key_name "$name"
      if [ ! -f "$KEYS_FILE" ] || ! grep -q "^KEY_${name}=" "$KEYS_FILE"; then
        echo "ERROR: key '$name' not found. Run 'bot key list' to see available keys." >&2
        return 1
      fi
      local tmp="${KEYS_FILE}.tmp.$$"
      umask 077
      {
        echo "# Managed by: bot key (gitignored, chmod 600)"
        echo "ACTIVE_KEY=$name"
        grep '^KEY_' "$KEYS_FILE" || true
      } > "$tmp"
      mv "$tmp" "$KEYS_FILE"
      chmod 600 "$KEYS_FILE"
      echo "Active cloud key set to: $name"
      if discord_is_running; then
        echo "Note: run 'bot restart cloud' to apply."
      fi
      ;;
    add)
      local name="${1:-}"
      local flag="${2:-}"
      validate_key_name "$name"
      local keyval=""
      if [ -t 0 ]; then
        read -r -s -p "Paste Google AI Studio API key for '$name': " keyval
        echo ""
      else
        IFS= read -r keyval || true
      fi
      keyval="$(printf '%s' "$keyval" | tr -d '[:space:]')"
      if [ -z "$keyval" ]; then
        echo "ERROR: empty API key aborted." >&2
        return 1
      fi
      local active=""
      if [ -f "$KEYS_FILE" ]; then
        active="$(awk -F= '/^ACTIVE_KEY=/{print $2; exit}' "$KEYS_FILE" | tr -d '[:space:]')"
      fi
      if [ -z "$active" ] || [ "$flag" = "--use" ]; then
        active="$name"
      fi
      local tmp="${KEYS_FILE}.tmp.$$"
      umask 077
      {
        echo "# Managed by: bot key (gitignored, chmod 600)"
        echo "ACTIVE_KEY=$active"
        if [ -f "$KEYS_FILE" ]; then
          grep '^KEY_' "$KEYS_FILE" | grep -v "^KEY_${name}=" || true
        fi
        printf 'KEY_%s=%s\n' "$name" "$keyval"
      } > "$tmp"
      mv "$tmp" "$KEYS_FILE"
      chmod 600 "$KEYS_FILE"
      echo "Saved key '$name' ($(mask_secret "$keyval")). Active key: $active"
      ;;
    rm)
      local name="${1:-}"
      validate_key_name "$name"
      if [ ! -f "$KEYS_FILE" ] || ! grep -q "^KEY_${name}=" "$KEYS_FILE"; then
        echo "ERROR: key '$name' not found." >&2
        return 1
      fi
      local active
      active="$(awk -F= '/^ACTIVE_KEY=/{print $2; exit}' "$KEYS_FILE" | tr -d '[:space:]')"
      local remaining
      remaining="$(grep '^KEY_' "$KEYS_FILE" | grep -v "^KEY_${name}=" || true)"
      if [ "$active" = "$name" ]; then
        active="$(printf '%s\n' "$remaining" | awk -F= '/^KEY_/{sub(/^KEY_/,"",$1); print $1; exit}')"
      fi
      local tmp="${KEYS_FILE}.tmp.$$"
      umask 077
      {
        echo "# Managed by: bot key (gitignored, chmod 600)"
        [ -n "$active" ] && echo "ACTIVE_KEY=$active"
        [ -n "$remaining" ] && printf '%s\n' "$remaining"
      } > "$tmp"
      mv "$tmp" "$KEYS_FILE"
      chmod 600 "$KEYS_FILE"
      echo "Removed key '$name'. Active key: ${active:-<none>}"
      ;;
    *)
      echo "Usage: $(basename "$0") key {list|use <name>|add <name> [--use]|rm <name>}" >&2
      return 2
      ;;
  esac
}

cmd_status() {
  local cfg_mode
  cfg_mode="$(read_configured_mode)"
  echo "=== MODE ==="
  echo "configured=$cfg_mode"
  if [ "$cfg_mode" = "local" ] || python3 "$LLM_CTL" status 2>/dev/null | grep -q '"running": true'; then
    echo "=== LLM ==="
    python3 "$LLM_CTL" status || true
  fi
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
  start)   shift; cmd_start "$@" ;;
  stop)    cmd_stop ;;
  restart) shift; cmd_restart "$@" ;;
  mode)    shift; cmd_mode "$@" ;;
  key)     shift; cmd_key "$@" ;;
  status)  cmd_status ;;
  logs)    shift; cmd_logs "$@" ;;
  *)
    echo "Usage: $(basename "$0") {start|restart [local|cloud]|stop|mode [local|cloud]|key <list|use|add|rm>|status|logs [llm|discord] [N]}"
    exit 2
    ;;
esac
