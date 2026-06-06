# Authentication

All REST and WebSocket requests require an active API key.

## REST

Send the key as a bearer token:

```http
Authorization: Bearer evcod_xxx
```

## WebSocket

Native browser WebSocket clients cannot set custom authorization headers reliably, so the core also accepts:

```text
ws://127.0.0.1:4865/ws/rpc?token=evcod_xxx
```

Non-browser clients may use the bearer header during the WebSocket upgrade.

## Key Management

The first server start creates a default key in the local state store and logs it. CLI commands:

```bash
go -C core run ./cmd/evcod-core key print
go -C core run ./cmd/evcod-core key rotate
```

`key rotate` revokes all active keys and creates a new default key.
