#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
CORE_PORT="${CORE_PORT:-10065}"
WEB_PORT="${WEB_PORT:-10066}"
TMP_DIR="$ROOT/.tmp"
STATE_PATH="${EVCOD_DEV_STATE:-$TMP_DIR/dev-state.json}"
KEY_PATH="$TMP_DIR/dev-api-key.txt"
CORE_BIN="$TMP_DIR/evcod-core-dev"
CORE_LOG="$TMP_DIR/dev-core.log"
WEB_LOG="$TMP_DIR/dev-webui.log"
CORE_PID=""
WEB_PID=""

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1"
    echo "Install it first, then run dev.command again."
    exit 127
  fi
}

cleanup() {
  echo
  echo "Stopping dev services..."
  if [[ -n "$WEB_PID" ]] && kill -0 "$WEB_PID" 2>/dev/null; then
    kill "$WEB_PID" 2>/dev/null || true
    wait "$WEB_PID" 2>/dev/null || true
  fi
  if [[ -n "$CORE_PID" ]] && kill -0 "$CORE_PID" 2>/dev/null; then
    kill "$CORE_PID" 2>/dev/null || true
    wait "$CORE_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

wait_for_http() {
  local url="$1"
  local header="${2:-}"
  local deadline=$((SECONDS + 30))
  local curl_args=(-fsS)
  if [[ -n "$header" ]]; then
    curl_args+=(-H "$header")
  fi
  until curl "${curl_args[@]}" "$url" >/dev/null 2>&1; do
    if (( SECONDS >= deadline )); then
      echo "Timed out waiting for $url"
      return 1
    fi
    sleep 0.5
  done
}

echo "Starting evcod dev environment..."
echo "Root: $ROOT"

require_command curl
require_command go
require_command node
require_command npm

mkdir -p "$TMP_DIR"
rm -f "$CORE_LOG" "$WEB_LOG"

echo "==> Installing WebUI dependencies if needed"
if [[ ! -d "$ROOT/webui/node_modules" ]]; then
  npm --prefix "$ROOT/webui" ci
fi

echo "==> Building Go core"
go -C "$ROOT/core" build -o "$CORE_BIN" ./cmd/evcod-core

echo "==> Preparing API key"
API_KEY="$("$CORE_BIN" --db "$STATE_PATH" key print)"
printf '%s\n' "$API_KEY" > "$KEY_PATH"

echo "==> Starting core on http://127.0.0.1:$CORE_PORT"
"$CORE_BIN" --bind "127.0.0.1:$CORE_PORT" --db "$STATE_PATH" serve >"$CORE_LOG" 2>&1 &
CORE_PID="$!"
wait_for_http "http://127.0.0.1:$CORE_PORT/api/system" "Authorization: Bearer $API_KEY"

echo "==> Starting WebUI on http://127.0.0.1:$WEB_PORT"
npm --prefix "$ROOT/webui" run dev -- --port "$WEB_PORT" >"$WEB_LOG" 2>&1 &
WEB_PID="$!"
wait_for_http "http://127.0.0.1:$WEB_PORT/"

cat <<EOF

evcod dev is running.

WebUI:   http://127.0.0.1:$WEB_PORT
Core:    http://127.0.0.1:$CORE_PORT
API key: $API_KEY

Logs:
  Core:  $CORE_LOG
  WebUI: $WEB_LOG

Use this connection in the WebUI if needed:
  Alias:    Local core
  Endpoint: http://127.0.0.1:$CORE_PORT
  API key:  $API_KEY

Press Ctrl-C to stop all services.
EOF

wait "$CORE_PID" "$WEB_PID"
