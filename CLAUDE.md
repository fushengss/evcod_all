# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository layout

This is a multi-module monorepo for **evcod**, a local-first remote terminal/coding-assistant tool. Three code modules plus Chinese design docs:

- `evcod/core/` — Go 1.26 backend service (`evcod-core` binary). Auth, projects, files, Git, workspace/worktrees, terminals (PTY), conversations, agent sessions, host metrics, and local state persistence. Serves both REST + WebSocket and (optionally) the built WebUI.
- `evcod/webui/` — React 19 + Vite 6 + TypeScript browser client (`evcod-webui`). Connects to one or more cores; provides terminals, file/Git panels, host dashboard, and chat. State via zustand; terminals via xterm; code editing via Monaco.
- `evcod_warp/` — Node.js (>=22, ESM) CLI `evcod-warp`. Bridges external AI agents (`claude`, `codex`, `gemini`, `qwen`, `opencode`, plus `fake` test fixture) to a running core, mirroring their conversation into the web chat.
- `evcod/docs/`, `chat_diff/`, `审查报告/`, `其他/`, `Chat 对齐文档.md` — Chinese design/architecture/review documents. API contract lives in `evcod/docs/api/` (see `rpc-protocol.md`, `overview.md`, `openapi.json`).

## Common commands

All commands below assume the repo root unless noted. The Go module path is `evcod/core`; use `go -C <dir>` rather than `cd`.

### Run the full dev environment
```bash
evcod/dev.command          # builds core, starts core (:10065) + webui dev (:10066), prints API key
```

### Full test/build pipeline (the CI equivalent)
```bash
evcod/test_scripts/run_full_tests.sh              # gofmt, go test, build, core API smoke, warp tests, webui build + browser E2E
evcod/test_scripts/run_full_tests.sh --no-browser # skip the Playwright browser flows
```

### Core (Go)
```bash
go -C evcod/core build -o ../../.tmp/evcod-core ./cmd/evcod-core
go -C evcod/core test ./...                       # all tests
go -C evcod/core test ./internal/services -run TestAgentCatalog   # single test
gofmt -w evcod/core                               # format (run before committing Go)
go -C evcod/core run ./cmd/evcod-core key print   # print/create default API key
go -C evcod/core run ./cmd/evcod-core key rotate  # revoke all keys, create a new one
go -C evcod/core run ./cmd/evcod-core serve       # run server (default bind 127.0.0.1:4865)
```

### WebUI (Node)
```bash
npm --prefix evcod/webui ci          # install
npm --prefix evcod/webui run dev     # vite dev server
npm --prefix evcod/webui run build   # tsc -b && vite build
# Browser E2E (Playwright-driven plain node scripts; require a running core + webui):
EVCOD_CORE_URL=... EVCOD_WEB_URL=... npm --prefix evcod/webui run test:smoke
# also: test:full-flow, test:feature-flow, test:agent-pane, test:agent-all
```

### Warp (Node)
```bash
npm --prefix evcod_warp test                      # node --test, all test/*.test.js
node --test evcod_warp/test/normalizer.test.js    # single test file
node evcod_warp/bin/evcod-warp.js --list          # list available agent backends
```

## Architecture

### Core service (Go)
Layered, dependency flows inward: `cmd/evcod-core/main.go` → `internal/app` → `internal/api` (HTTP/WS router) → `internal/services` → `internal/store` + `internal/platform` + `internal/events`.

- **`app.New` wiring**: opens the store, creates the events hub, constructs `services.Services` (a struct aggregating `Keys`, `Projects`, `Files`, `Git`, `Terminal`, `Chat`, `Agent`, `Host`, workspace). `Serve` ensures an API key, exports `EVCOD_CORE_URL`/`EVCOD_API_KEY` into the process env (so a colocated warp/agent can find the core), starts the host metrics loop and the scheduled chat queue, then serves HTTP.
- **Store (`internal/store/store.go`)**: persistence is a **single JSON file** loaded fully into memory behind a `sync.RWMutex` — there is no SQL database despite the `--db` flag naming. The `state` struct is the entire schema; every entity list (projects, worktrees, conversations, messages, agent sessions/turns, timeline events, terminal panes, host metrics, audit logs, etc.) lives there and is rewritten on change. Keep this in mind for performance and concurrency.
- **API router (`internal/api/router.go`)**: a single `http.ServeMux`. `ServeHTTP` applies CORS, optionally serves the built WebUI for non-`/api`/`/ws` GETs (`serveWebUI`, path-traversal guarded), then authenticates every `/api`/`/ws` request by bearer token (or `?token=` for browser WebSockets) and checks scope before dispatching. Two WebSocket endpoints: `/ws/rpc` (client RPC) and `/ws/relay` (agent/relay).
- **Platform abstraction (`internal/platform`)**: `NewRuntime()` factory selects an implementation; `common/` holds cross-platform defaults, `mac/` and `win/` hold OS specifics (PTY, default state path, host metrics). Add OS-specific behavior here, not in services.
- **Events hub (`internal/events/hub.go`)**: in-process pub/sub. Services publish events (terminal output, chat/timeline updates, host metrics) that the WS layer fans out to subscribers.

### WS RPC protocol
JSON envelopes (`type: request|response|event`) inspired by muxy — see `evcod/docs/api/rpc-protocol.md` for the method table (`terminal.*`, `conversation.*`, etc.). REST endpoints and the RPC protocol are two parallel surfaces over the same services; keep both in sync when adding capabilities, and update `evcod/docs/api/` + `openapi.json`.

### Agent bridge (warp)
`evcod_warp` connects to a core via `CoreBridge` (`src/core-bridge.js`: REST for conversations/messages, WS for events). `src/cli.js` routes by agent type: **native agents** (`claude`, `codex`, `gemini`, `qwen`, `opencode`) run their real TUI inside a core terminal pane and mirror output to web chat (`native-agent.js`, `opencode-tui.js`); only `fake` uses the legacy readline `SessionController` scheme. Backends live in `src/backends/`, transports (jsonl/jsonrpc) in `src/transports/`, output normalization in `normalizer.js`. The agent catalog the WebUI shows is computed server-side in `core/internal/services/agent_catalog.go` by probing for agent binaries and config (env-var overrides like `EVCOD_CLAUDE_BIN`/`EVCOD_CLAUDE_MODEL`).

## Configuration & auth
- Core config (`internal/config`): `EVCOD_BIND` (default `127.0.0.1:4865`), `EVCOD_DB` (state JSON path), `EVCOD_WEBUI_DIR` (serve built WebUI). Flags `--bind`, `--db`, `--webui-dir` override.
- Auth: every request needs an API key. REST/non-browser WS use `Authorization: Bearer evcod_xxx`; browser WebSockets pass `?token=evcod_xxx`. The first server start auto-creates a default key; `key rotate` revokes all keys.

## Conventions
- `gofmt` is enforced by the test pipeline — format Go before committing.
- Most documentation and many code comments are in Chinese; match the surrounding language when editing docs.
- Browser E2E "tests" in `webui/tests/` and `test_scripts/*.mjs` are standalone node scripts (Playwright-driven), not a unit-test framework — they need a live core + webui and the `EVCOD_CORE_URL`/`EVCOD_WEB_URL`/`EVCOD_API_KEY` env vars.
