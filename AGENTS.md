# Repository Guidelines

## Project Structure & Module Organization
This repository contains multiple related modules:

- `evcod/core`: Go service entrypoint in `cmd/evcod-core`, with implementation under `internal/`.
- `evcod/webui`: React 19 + TypeScript + Vite frontend. App code lives in `src/`, static files in `public/`, and browser flow tests in `tests/`.
- `evcod_warp`: Node.js CLI bridge package. Runtime code lives in `src/`, executable wrapper in `bin/`, and tests in `test/`.
- `evcod/docs` and `evcod_warp/docs`: product and API documentation.
- `evcod/scripts` and `evcod/test_scripts`: helper scripts used during local development.

## Build, Test, and Development Commands
Run commands from the relevant module directory.

- `cd evcod/webui && npm run dev`: start the Vite dev server on `127.0.0.1`.
- `cd evcod/webui && npm run build`: type-check and build the frontend.
- `cd evcod/webui && npm run test:smoke`: run the basic UI smoke flow. Other targeted flows include `test:full-flow` and `test:agent-pane`.
- `cd evcod/core && go test ./...`: run all Go unit tests.
- `cd evcod_warp && npm test`: run Node's built-in test suite.
- `cd evcod_warp && npm start`: launch the CLI entrypoint.

## Coding Style & Naming Conventions
Follow existing file patterns rather than introducing a new style.

- Go: use `gofmt`, keep packages under `internal/*`, and use mixedCaps for exported names.
- Web UI: TypeScript with 2-space indentation, `PascalCase` for React components, and `camelCase` for helpers and store methods.
- Node CLI: ESM modules, `camelCase` exports, and focused files such as `core-bridge.js` or `session-controller.js`.
- Test files should stay close to the current naming pattern: `*_test.go`, `*.test.js`, and flow scripts like `feature-flow.mjs`.

## Testing Guidelines
Add or update tests with behavior changes.

- Go tests live beside implementation files under `evcod/core/internal/...`.
- `evcod/webui/tests/*.mjs` covers end-to-end flows; prefer adding a targeted script when changing UI behavior.
- `evcod_warp/test/*.test.js` uses `node:test` and `assert/strict`.

## Commit & Pull Request Guidelines
Recent history follows conventional commits with optional scopes, for example: `feat(core,webui,warp): ...` and `test(webui): ...`.

- Use `type(scope): summary` where practical (`feat`, `fix`, `test`, `perf`).
- Keep summaries specific to the affected module.
- Pull requests should explain user-visible changes, list commands run for verification, and include screenshots for Web UI changes.
