# Terminal API

Terminal panes are live PTY sessions. On Windows, the MVP uses the platform PTY through `portable-pty`, which maps to ConPTY on supported Windows versions.

## REST

Create a pane:

```http
POST /api/terminal/panes
Content-Type: application/json

{ "projectId": "project-id", "rows": 30, "cols": 100 }
```

Send input:

```http
POST /api/terminal/panes/{paneId}/input
Content-Type: application/json

{ "data": "dir\r", "encoding": "utf8" }
```

Resize:

```http
POST /api/terminal/panes/{paneId}/resize
Content-Type: application/json

{ "rows": 40, "cols": 120 }
```

Close:

```http
DELETE /api/terminal/panes/{paneId}
```

## Output

Terminal output is emitted on WebSocket as raw VT bytes encoded with base64:

```json
{
  "type": "event",
  "event": "terminalOutput",
  "payload": {
    "paneId": "pane-id",
    "data": "base64-vt-bytes",
    "encoding": "base64",
    "timestamp": "2026-06-02T00:00:00Z"
  }
}
```

