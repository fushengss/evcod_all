# evcod Core API Overview

`evcod-core` is a Go local-first service for remote terminal assistance. The MVP binds to `127.0.0.1:4865` by default, persists local state, and exposes REST for resource management plus WebSocket RPC for real-time terminal and conversation events.

## Products

- `core`: Go binary. Owns projects, terminal panes, files, conversations, audit records, API keys, and real-time RPC. Common business/API code is shared; macOS and Windows differences are isolated under the platform factory.
- `webui`: React/Vite browser client. Connects to one or more cores with an endpoint and API key.

## Base URLs

- REST: `http://127.0.0.1:4865/api`
- WebSocket RPC: `ws://127.0.0.1:4865/ws/rpc`

## Versioning

The MVP reports `protocolVersion: 1` from `GET /api/system`. A future stable API should move REST paths to `/api/v1` and keep the RPC `protocolVersion` in the connection handshake.

## Mobile Client Flow

1. Obtain an API key from the user or a pairing flow.
2. Call `GET /api/system` with `Authorization: Bearer <key>`.
3. Call `GET /api/projects`, then select a project.
4. Create a terminal pane with `POST /api/terminal/panes`.
5. Connect to `/ws/rpc?token=<key>` and listen for `terminalOutput`.
6. Send input with `terminal.input` over RPC or `POST /api/terminal/panes/{id}/input`.
7. Create or resume a conversation with `/api/conversations`.
