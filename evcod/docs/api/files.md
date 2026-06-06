# Files API

File paths are project-relative. The core rejects root, drive-prefix, and parent-directory traversal components.

## List

```http
GET /api/files/list?projectId=<id>&path=src
```

## Read

```http
GET /api/files/read?projectId=<id>&path=README.md
```

## Write

```http
PUT /api/files/write
Content-Type: application/json

{ "projectId": "project-id", "path": "notes.txt", "content": "hello" }
```

Writes create an `audit_logs` row with action `file.write`.

## Manage

```http
POST /api/files/create
POST /api/files/mkdir
POST /api/files/rename
DELETE /api/files/delete?projectId=<id>&worktreeId=<id>&path=old.txt
```

Create, mkdir, and rename bodies are JSON. All write operations are audited.

## Search

```http
GET /api/files/search?projectId=<id>&q=TODO&path=src
```

The MVP searches text files up to 1 MB and returns up to 200 line hits.
