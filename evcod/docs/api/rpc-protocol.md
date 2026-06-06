# WebSocket RPC Protocol

The RPC channel uses JSON envelopes inspired by muxy.

## Request

```json
{
  "type": "request",
  "id": "client-generated-id",
  "method": "terminal.create",
  "payload": { "projectId": "project-id", "rows": 30, "cols": 100 }
}
```

## Response

```json
{
  "type": "response",
  "id": "client-generated-id",
  "ok": true,
  "payload": {}
}
```

Errors:

```json
{
  "type": "response",
  "id": "client-generated-id",
  "ok": false,
  "error": { "code": "method_not_found", "message": "unknown RPC method" }
}
```

## Event

```json
{
  "type": "event",
  "event": "terminalOutput",
  "payload": {}
}
```

## Methods

| Method | Payload | Result |
| --- | --- | --- |
| `project.list` | `{}` | `Project[]` |
| `terminal.list` | `{}` | `TerminalPane[]` |
| `terminal.create` | `{ projectId?, rows?, cols? }` | `TerminalPane` |
| `terminal.input` | `{ paneId, data, encoding? }` | `{ ok: true }` |
| `terminal.resize` | `{ paneId, rows, cols }` | `{ ok: true }` |
| `terminal.snapshot` | `{ paneId }` | `{ paneId, data, encoding }` |
| `terminal.close` | `{ paneId }` | `{ ok: true }` |
| `conversation.list` | `{}` | `Conversation[]` |
| `conversation.create` | `{ projectId?, title? }` | `Conversation` |
| `conversation.send` | `{ conversationId, content }` | `{ messages }` |

## Events

| Event | Payload |
| --- | --- |
| `terminalOutput` | `{ paneId, data, encoding: "base64", timestamp }` |
| `terminalSnapshot` | Reserved for future full-screen snapshots |
| `paneOwnershipChanged` | Pane create/close status |
| `message.stream` | `{ conversationId, message }` |
| `tool.call` | Tool call metadata |
| `tool.result` | Tool result metadata |
| `confirmation.requested` | Reserved for dangerous operation approval |
| `turn.completed` | Conversation turn completion |

