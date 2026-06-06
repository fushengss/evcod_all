# Errors

Errors use HTTP status codes for REST and structured error objects for REST and RPC.

## REST Shape

```json
{
  "code": "unauthorized",
  "message": "missing or invalid API key"
}
```

## Common Codes

| Code | Meaning |
| --- | --- |
| `unauthorized` | Missing, revoked, or invalid API key |
| `bad_request` | Invalid input or unsafe path |
| `not_found` | Project, pane, conversation, or method was not found |
| `method_not_found` | Unknown RPC method |
| `invalid_json` | WebSocket message could not be decoded |
| `internal_error` | Unexpected core failure |

