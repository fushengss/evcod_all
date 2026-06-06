# Workspace, Worktrees, and Git

This API mirrors the core Muxy auxiliary model in a Windows MVP shape: projects own worktrees, worktrees own lightweight workspace tabs, and Git operations run against the active project/worktree root.

## Worktrees

```http
GET /api/worktrees?projectId=<project-id>
POST /api/worktrees/refresh
DELETE /api/worktrees/{worktreeId}
```

Create:

```http
POST /api/worktrees
Content-Type: application/json

{
  "projectId": "project-id",
  "name": "feature-login",
  "path": "C:\\worktrees\\feature-login",
  "branch": "feature/login",
  "createBranch": true,
  "baseBranch": "main"
}
```

Primary worktrees cannot be removed.

## Workspace Tabs

Tabs are persisted metadata for `terminal`, `vcs`, `editor`, and `diffViewer` views.

```http
GET /api/workspace/tabs?projectId=<project-id>&worktreeId=<worktree-id>
POST /api/workspace/tabs
PUT /api/workspace/tabs/{tabId}
DELETE /api/workspace/tabs/{tabId}
```

Create body:

```json
{
  "projectId": "project-id",
  "worktreeId": "worktree-id",
  "kind": "editor",
  "title": "README.md",
  "path": "README.md"
}
```

## Git

```http
GET /api/git/status?projectId=<project-id>&worktreeId=<worktree-id>
GET /api/git/diff?projectId=<project-id>&worktreeId=<worktree-id>&path=src/main.rs&staged=false
GET /api/git/branches?projectId=<project-id>&worktreeId=<worktree-id>
POST /api/git/stage
POST /api/git/unstage
POST /api/git/discard
POST /api/git/commit
POST /api/git/pull
POST /api/git/push
```

Stage/unstage body:

```json
{ "projectId": "project-id", "worktreeId": "worktree-id", "paths": ["README.md"] }
```

Commit body:

```json
{ "projectId": "project-id", "worktreeId": "worktree-id", "message": "Update docs", "stageAll": false }
```

