# Repository Guidelines

## Project Structure & Module Organization

This monorepo contains three active code areas. `evcod/core/` is the Go backend service, with the entry point in `cmd/evcod-core/` and internal packages under `internal/` for API routing, services, storage, platform integration, events, and config. `evcod/webui/` is the React 19 + Vite + TypeScript client; source lives in `src/`, reusable UI in `src/components/`, chat-specific code in `src/chat/`, browser scripts in `tests/`, and static files in `public/`. `evcod_warp/` is a Node.js ESM CLI bridge; runtime code is in `src/`, command entry points are in `bin/`, and Node tests are in `test/`. Documentation is mainly under `evcod/docs/`, `chat_diff/`, and Chinese review/design documents at the repo root.

## Build, Test, and Development Commands

- `evcod/dev.command`: start the local development environment, including core and WebUI.
- `evcod/test_scripts/run_full_tests.sh`: run the full pipeline: Go formatting/tests/build, core smoke tests, warp tests, WebUI build, and browser flows.
- `evcod/test_scripts/run_full_tests.sh --no-browser`: run the pipeline without Playwright browser flows.
- `go -C evcod/core test ./...`: run all Go tests.
- `go -C evcod/core build -o ../../.tmp/evcod-core ./cmd/evcod-core`: build the core binary.
- `npm --prefix evcod/webui run build`: type-check and build the WebUI.
- `npm --prefix evcod/webui run dev`: start Vite on `127.0.0.1`.
- `npm --prefix evcod_warp test`: run Node tests for the warp CLI.

## Coding Style & Naming Conventions

Format Go with `gofmt`; use package-local tests named `*_test.go`. TypeScript and React files use ESM imports, functional components, and existing component naming such as `ConversationView.tsx`. Keep Node code in `evcod_warp` as ESM and require Node `>=22`. Match the surrounding documentation language; many docs and comments are Chinese.

## Testing Guidelines

Place Go tests beside the package they cover. WebUI browser flows are standalone Node/Playwright scripts in `evcod/webui/tests/` and may require `EVCOD_CORE_URL`, `EVCOD_WEB_URL`, and `EVCOD_API_KEY`. Warp tests use the built-in `node --test` runner and follow `*.test.js` naming.

## Commit & Pull Request Guidelines

Recent commits mostly use Conventional Commit style, for example `feat(core,webui,warp): ...`, `fix: ...`, `perf: ...`, and `test(webui): ...`. Prefer scoped, imperative subjects. Pull requests should summarize behavior changes, list validation commands run, link related issues or design docs, and include screenshots or recordings for visible WebUI changes.

## Security & Configuration Tips

Core requests require API keys. Use `go -C evcod/core run ./cmd/evcod-core key print` to create or print the default key and `key rotate` when credentials may be exposed. Avoid committing local state files, generated archives, or secrets.
