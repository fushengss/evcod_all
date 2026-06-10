#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CORE_PORT="${CORE_PORT:-10065}"
WEB_PORT="${WEB_PORT:-10066}"
RUN_BROWSER="1"

usage() {
  cat <<'EOF'
Usage: test_scripts/run_full_tests.sh [--no-browser]

Formats, tests, builds, and starts the Go core, runs core API smoke tests,
builds the Web UI, and runs the existing browser E2E flows unless --no-browser
is provided.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-browser)
      RUN_BROWSER="0"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

CORE_PATH="$ROOT/core"
TMP_DIR="$ROOT/.tmp"
DB_PATH="$TMP_DIR/evcod-e2e-state.json"
KEY_PATH="$TMP_DIR/e2e-key.txt"
CORE_LOG="$TMP_DIR/core-go.log"
WEB_LOG="$TMP_DIR/webui.log"
CORE_PID=""
WEB_PID=""

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Required command not found: $1" >&2
    exit 127
  fi
}

cleanup() {
  if [[ -n "$WEB_PID" ]] && kill -0 "$WEB_PID" 2>/dev/null; then
    kill "$WEB_PID" 2>/dev/null || true
    wait "$WEB_PID" 2>/dev/null || true
  fi
  if [[ -n "$CORE_PID" ]] && kill -0 "$CORE_PID" 2>/dev/null; then
    kill "$CORE_PID" 2>/dev/null || true
    wait "$CORE_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

wait_for_http() {
  local url="$1"
  local header="$2"
  local deadline=$((SECONDS + 30))
  local curl_args=(-fsS)
  if [[ -n "$header" ]]; then
    curl_args+=(-H "$header")
  fi
  until curl "${curl_args[@]}" "$url" >/dev/null 2>&1; do
    if (( SECONDS >= deadline )); then
      echo "Timed out waiting for $url" >&2
      return 1
    fi
    sleep 0.5
  done
}

seed_browser_fixture() {
  local project_dir="$TMP_DIR/e2e-project"
  mkdir -p "$project_dir"
  if [[ ! -d "$project_dir/.git" ]]; then
    git -C "$project_dir" init >/dev/null
  fi
  node - "$API_KEY" "$project_dir" "$CORE_PORT" <<'NODE'
const [apiKey, projectDir, corePort] = process.argv.slice(2);
const response = await fetch(`http://127.0.0.1:${corePort}/api/projects`, {
  method: 'POST',
  headers: {
    authorization: `Bearer ${apiKey}`,
    'content-type': 'application/json',
  },
  body: JSON.stringify({ name: 'E2E Project', path: projectDir }),
});
if (!response.ok) {
  throw new Error(`fixture project failed: ${response.status} ${await response.text()}`);
}
NODE
}

mkdir -p "$TMP_DIR"
rm -f "$DB_PATH" "$KEY_PATH" "$CORE_LOG" "$WEB_LOG"

require_command curl
require_command git
require_command go
require_command node
require_command npm

echo "==> Formatting Go core"
gofmt -w "$CORE_PATH"

echo "==> Testing Go core"
go -C "$CORE_PATH" test ./...

echo "==> Building Go core"
go -C "$CORE_PATH" build -o "$TMP_DIR/evcod-core" ./cmd/evcod-core

echo "==> Preparing API key"
API_KEY="$("$TMP_DIR/evcod-core" --db "$DB_PATH" key print)"
printf '%s\n' "$API_KEY" > "$KEY_PATH"

echo "==> Starting Go core on 127.0.0.1:$CORE_PORT"
"$TMP_DIR/evcod-core" --bind "127.0.0.1:$CORE_PORT" --db "$DB_PATH" serve >"$CORE_LOG" 2>&1 &
CORE_PID="$!"
wait_for_http "http://127.0.0.1:$CORE_PORT/api/system" "Authorization: Bearer $API_KEY"

echo "==> Running core API smoke tests"
EVCOD_CORE_URL="http://127.0.0.1:$CORE_PORT" EVCOD_API_KEY="$API_KEY" \
  node "$ROOT/test_scripts/core_api_smoke.mjs"

echo "==> Testing evcod_warp"
npm --prefix "$ROOT/../evcod_warp" test

echo "==> Running fake agent E2E"
EVCOD_CORE_URL="http://127.0.0.1:$CORE_PORT" EVCOD_API_KEY="$API_KEY" \
  node "$ROOT/test_scripts/fake_agent_e2e.mjs"

echo "==> Installing/building Web UI"
if [[ ! -d "$ROOT/webui/node_modules" ]]; then
  npm --prefix "$ROOT/webui" ci
fi
npm --prefix "$ROOT/webui" run build

if [[ "$RUN_BROWSER" == "1" ]]; then
  echo "==> Seeding browser fixture project"
  seed_browser_fixture

  echo "==> Starting Web UI on 127.0.0.1:$WEB_PORT"
  npm --prefix "$ROOT/webui" run dev -- --port "$WEB_PORT" >"$WEB_LOG" 2>&1 &
  WEB_PID="$!"
  wait_for_http "http://127.0.0.1:$WEB_PORT/" ""

  echo "==> Running browser E2E tests"
  EVCOD_CORE_URL="http://127.0.0.1:$CORE_PORT" EVCOD_WEB_URL="http://127.0.0.1:$WEB_PORT" npm --prefix "$ROOT/webui" run test:smoke
  EVCOD_CORE_URL="http://127.0.0.1:$CORE_PORT" EVCOD_WEB_URL="http://127.0.0.1:$WEB_PORT" npm --prefix "$ROOT/webui" run test:full-flow
  EVCOD_CORE_URL="http://127.0.0.1:$CORE_PORT" EVCOD_WEB_URL="http://127.0.0.1:$WEB_PORT" npm --prefix "$ROOT/webui" run test:feature-flow
  EVCOD_CORE_URL="http://127.0.0.1:$CORE_PORT" EVCOD_WEB_URL="http://127.0.0.1:$WEB_PORT" npm --prefix "$ROOT/webui" run test:agent-pane
  EVCOD_CORE_URL="http://127.0.0.1:$CORE_PORT" EVCOD_WEB_URL="http://127.0.0.1:$WEB_PORT" npm --prefix "$ROOT/webui" run test:agent-all
else
  echo "==> Skipping browser E2E tests (--no-browser)"
fi

echo "all tests ok"
