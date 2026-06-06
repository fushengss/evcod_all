# Conversation API

Conversations and messages are persisted in SQLite. The MVP includes the storage, streaming envelopes, and tool-call event shape; a production LLM provider can be attached inside core without changing clients.

## Create

```http
POST /api/conversations
Content-Type: application/json

{ "projectId": "project-id", "title": "Remote assistance" }
```

## List Messages

```http
GET /api/conversations/{conversationId}/messages
```

## Send Message

```http
POST /api/conversations/{conversationId}/messages
Content-Type: application/json

{ "content": "Run tests and summarize failures" }
```

## Stream Events

Clients should subscribe to WebSocket events:

- `message.stream`
- `tool.call`
- `tool.result`
- `confirmation.requested`
- `turn.completed`

