# HAPI AI Agent 消息全链路解析（详细版）

> 适用源码：`参考项目/hapi`，CLI ↔ Hub ↔ Web 三端架构。
> 详细程度：极尽——每个关键点都带 `file:line` 引用，方便跳读。
> 涵盖主题：HAPI 怎么启动 AI Agent、怎么获得会话消息、怎么处理会话消息为网页。

---

## 0. 总体数据流

```
┌──────────────┐   spawn    ┌──────────────────┐
│  cli start   │ ─────────▶ │ Claude/Codex/    │
│  hapi claude │            │ Gemini/Cursor/   │
│  hapi codex  │            │ Opencode/Kimi    │
│  hapi gemini │ ◀────JSONL─│  (子进程)         │
└──────┬───────┘            └──────────────────┘
       │ socket.io(/cli)
       │ .emit('message'/'update-metadata'/'update-state'/'session-alive'/'session-end')
       ▼
┌──────────────┐   SQLite   ┌──────────────────┐
│    Hub       │ ─────────▶ │ store/messages   │
│  (Hono+SSE)  │            │ store/sessions   │
└──────┬───────┘            └──────────────────┘
       │ SSE /api/events
       │ REST /api/sessions/:id/messages
       ▼
┌──────────────┐            ┌──────────────────┐
│   Web (PWA)  │ ─────────▶ │  AssistantUI     │
│  TanStack    │            │  HappyThread     │
└──────────────┘            └──────────────────┘
```

消息分类：

- **local**：CLI 本地终端输入
- **remote**：Web 端发到 hub，hub 经 socket.io `update{t:'new-message'}` 转给 CLI，CLI 入队 `messageQueue`
- **agent 事件**：CLI 解析 SDK 流产生的 `assistant`/`user`/`result`/`system` 等 JSONL，通过 `sendClaudeSessionMessage` / `sendAgentMessage` 打包成 `role:'agent'` 消息回传 hub

`shared` 包提供跨端类型 + Zod schema；所有跨 socket 边界的数据都走 Zod 校验。

---

## 1. HAPI 怎么启动 AI Agent

### 1.1 入口与命令分发

入口 `cli/src/index.ts` → `runCli()`：

- `cli/src/commands/runCli.ts:43` 解析参数 `getCliArgs()`
- `cli/src/commands/runCli.ts:62` 调 `resolveCommand(argv, ...)` 匹配
- `cli/src/commands/runCli.ts:97` 调 `command.run(context)`

注册表 `cli/src/commands/registry.ts` 列出全部 subcommand：

| 命令 | 文件 | 说明 |
|------|------|------|
| 默认 `claude` | `cli/src/commands/claude.ts` | Claude Code |
| `codex` | `cli/src/commands/codex.ts` | Codex |
| `gemini` | `cli/src/commands/gemini.ts` | Gemini（ACP） |
| `kimi` | `cli/src/commands/kimi.ts` | Kimi（ACP） |
| `opencode` | `cli/src/commands/opencode.ts` | OpenCode（ACP） |
| `cursor` | `cli/src/commands/cursor.ts` | Cursor（ACP） |
| `auth` | `cli/src/commands/auth.ts` | 登录 |
| `connect` | `cli/src/commands/connect.ts` | 接 hub |
| `mcp` | `cli/src/commands/mcp.ts` | HAPI MCP 子命令 |
| `hub` | `cli/src/commands/hub.ts` | 内嵌 hub |
| `server` | `cli/src/commands/server.ts` | 启动 RPC server |
| `runner` | `cli/src/commands/runner.ts` | runner daemon |
| `resume` | `cli/src/commands/resume.ts` | 恢复已存在 session |
| `notify` | `cli/src/commands/notify.ts` | 通知 |
| `doctor` | `cli/src/commands/doctor.ts` | 健康检查 |
| `hookForwarder` | `cli/src/commands/hookForwarder.ts` | hook 转发 |

`claude` 解析参数（`cli/src/commands/claude.ts:18-60`）：

```
--permission-mode {default|acceptEdits|bypassPermissions|plan|...}
--yolo / --dangerously-skip-permissions
--model <name>
--effort {low|medium|high}
--started-by {local|web|hub|...}
--hapi-starting-mode {local|remote}
```

主调用链：

```
claude.ts:initializeToken
  → maybeAutoStartServer
  → authAndSetupMachineIfNeeded
  → runClaude(options)
```

### 1.2 Claude 启动主路径

`cli/src/claude/runClaude.ts:runClaude(options)`：

1. `bootstrapSession` 或 `bootstrapExistingSession`（`cli/src/agent/sessionFactory.ts`）
   - 收集 `MachineMetadata`（`buildMachineMetadata`）含 `host / metadataVersion / cliVersion / capabilities`
   - 收集 `SessionMetadata`（`buildSessionMetadata`）含 `flavor='claude' / startedBy / path / worktree / capabilities.terminal / permissionMode`
   - 调 hub REST `POST /cli/sessions` 或 `getOrCreateSession`
   - 拿到 `Session` + `ApiSessionClient` + `machineId` + `startedBy` + `workingDirectory`

2. `startHappyServer()`（`cli/src/claude/happyServer.ts`）
   - 启本地 Socket 服务（`ws://127.0.0.1:port`）
   - 暴露 HAPI 自定义 MCP 工具 `mcp__hapi__change_title` 等
   - 让 Claude 通过 MCP server 的方式调用 hapi 能力

3. `startHookServer()`（`cli/src/claude/hookServer.ts`）
   - 启 HTTP 端口（默认 19599，可被 `HAPI_HOOK_PORT` 覆盖）
   - 接收 Claude 触发的 hook：`UserPromptSubmit` / `SessionStart` / `Stop` / `PreToolUse` / `PostToolUse` / `Notification` / `SessionEnd`
   - 关键 hook：`PreToolUse` 用来注入 permission 决策；`SessionStart` 用来重设 session 上下文；`Stop` 用来标记轮次结束

4. `generateHookSettingsFile()`（`cli/src/claude/hookSettings.ts`）
   - 写 `~/.hapi/hooks/settings.json` 把 hook 命令和端口告诉 Claude Code
   - 格式：`{ "hooks": { "PreToolUse": [{"hooks": [{"type": "command", "command": "curl ..."}]}], ... } }`

5. 创建 `Session`（`cli/src/claude/session.ts`）：
   - 包装 `ApiSessionClient` 暴露更高层方法
   - `session.onUserMessage(cb)` 注册本地→agent 的入队回调
   - `session.onCancelQueuedMessage(cb)` 注册 cancel 回调
   - 维护 `messageQueue: MessageQueue2<EnhancedMode>`

6. `createRunnerLifecycle()` + `registerKillSessionHandler()`
   - 接 hub 的 RPC `RPC_METHODS.KillSession` → 终止子进程
   - 接 `RPC_METHODS.LocalHandoff` → 切到 local 模式

7. `runClaude(options)` 进一步分两条路径（`runLocalRemoteSession`）：

```ts
// cli/src/claude/loop.ts:31
async function runLocalRemoteSession(session, runner, options) {
    if (options.startingMode === 'local') {
        await claudeLocalLauncher({...})
    } else {
        await claudeRemoteLauncher({...})
    }
}
```

### 1.3 Claude 子进程（`claudeRemote` / `claudeLocal`）

`cli/src/claude/claudeRemote.ts:claudeRemote({...})` 是核心循环：

1. **构造 prompt**：
   - 第一次从 `messageQueue.waitForMessagesAndGetAsString()` 拉
   - 后续 `scheduleNextMessage()` 后台轮询

2. **special command 解析**（`cli/src/parsers/specialCommands.ts`）：
   - `/clear` → 调 `session.clearMessages()` 发清空事件
   - `/compact` → 在 message 前注入 `compact` 指令
   - `/plan` → 切到 plan mode

3. **message 增强**（`formatMessageWithAttachments`）：
   - 把 `attachments` 转换为 `[[ATTACHMENT ...]]` 占位符
   - 把 `meta.customSystemPrompt` / `meta.fallbackModel` / `meta.allowedTools` / `meta.disallowedTools` 抽出来
   - 拼装最终 `messages: SDKUserMessage[]`

4. **spawn 子进程**（`cli/src/claude/sdk/query.ts:query`）：
   - `spawn(spawnCommand, spawnArgs, {stdio:['pipe','pipe','pipe']})`
   - 子进程命令：`claude -p --output-format=stream-json --verbose --input-format=stream-json --model=...`
   - `spawnCommand` 默认 `claude`，可被 `HAPI_CLAUDE_BIN` 覆盖
   - stdin 写 `SDKUserMessage` JSON 行
   - stdout/readline 逐行读 `SDKMessage` JSON

5. **SDKMessage 处理**（`cli/src/claude/sdk/types.ts`）：
   - `system` / `init` 消息 → `onSessionFound` 回调（hookserver 用此记 `session_file` 路径）
   - `assistant` → `convert(sdkMessage)` → `claudeSession.sendMessage` → hub
   - `user` → 跳过（system-injected 的会回环）
   - `result` → `onReady(true)` + `scheduleNextMessage()`
   - `tool_use` / `tool_result` → 通过 `convert` 配对父子链
   - 控制协议 `control_request`（`can_use_tool`）走 `permissionHandler.handleToolCall`
   - `control_response` / `control_cancel_request` 走 RpcHandlerManager

6. **message 转换器**（`cli/src/claude/utils/sdkToLogConverter.ts:convert`）：
   - 维护 `lastUuid` + `sidechainLastUUID` 两个 stateful 字段
   - user 块：合并到当前 user message
   - assistant 块：分派 `text` / `thinking` / `tool_use` / `tool_result`
   - `rate_limit_event` → 拼字符串 `Claude AI usage limit warning|<ts>|<pct>|<type>` 当作 text
   - 终止未完成 tool：`generateInterruptedToolResult(toolUse)`
   - `init` 阶段缓存 `resolvedModel` / `modelContextWindow`；`result` 阶段用 `modelUsage[resolvedModel].contextWindow` 回填

### 1.4 多 agent 路径（ACP）

`cli/src/agent/AgentRegistry.ts` 静态注册：

```
factories: Map<agentType, AgentBackendFactory>
```

`AgentBackend` 接口（`cli/src/agent/types.ts`）：

```ts
interface AgentBackend {
    initialize(): Promise<void>
    newSession({cwd, mcpServers}): Promise<{sessionId}>
    setModel(model): Promise<void>
    setConfigOption(option, value): Promise<void>
    prompt(messages): AsyncIterable<AgentMessage>
    cancelPrompt(): Promise<void>
    respondToPermission(requestId, decision): Promise<void>
    onPermissionRequest(callback): void
    disconnect(): Promise<void>
}
```

`AgentMessage` 类型（`cli/src/agent/types.ts`）：

```ts
type AgentMessage =
    | { type:'text', text }
    | { type:'reasoning', text }
    | { type:'tool_call', id, name, input, ... }
    | { type:'tool_result', toolUseId, content, isError }
    | { type:'usage', input, output, cacheRead, cacheCreation }
    | { type:'plan', entries }
    | { type:'turn_complete', stopReason }
    | { type:'error', message }
```

`PermissionRequest` 形态：

```ts
type PermissionRequest = {
    id: string
    tool: string
    arguments: unknown
    options: Array<{
        optionId: string
        name: string
        kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
    }>
}
```

主循环（`cli/src/agent/runners/runAgentSession.ts:runAgentSession`）：

1. `bootstrapSession` → `AgentRegistry.create(agentType).initialize()`
2. `PermissionAdapter`（`cli/src/agent/permissionAdapter.ts`）监听 `backend.onPermissionRequest`
3. `startHappyServer` 启 MCP 端口
4. `backend.newSession({cwd, mcpServers})` 创建 agent session
5. 循环：`messageQueue.waitForMessagesAndGetAsString()` → `backend.prompt()` → `convertAgentMessage(agentMessage)` → `session.sendAgentMessage(converted)`
6. 2 秒 keepAlive 调 `session.keepAlive(true, currentMode)`
7. 注册 RPC `RPC_METHODS.SetSessionConfig` / `RPC_METHODS.Abort` / `RPC_METHODS.LocalHandoff` / `RPC_METHODS.Permission` / kill 处理器

`PermissionAdapter` 核心：

- 接 `backend.onPermissionRequest(req)` →
- 调 `resolveToolAutoApprovalDecision(req, permissionMode)` 自动通过
- 否则 `session.updateAgentState` 写 `requests[id]`，推到 hub
- hub RPC 收到 `Permission` 响应后调 `backend.respondToPermission`，写 `completedRequests[id]`

#### ACP 后端（`cli/src/agent/backends/acp/`）

`AcpSdkBackend.ts` 实现 `AgentBackend` 适配 Anthropic 推出的 Agent Client Protocol：

- **stdin/stdout JSON-RPC 2.0**（`AcpStdioTransport.ts`）行缓冲
- `initialize` 带 retry + capability 协商
- `newSession` 带 retry，调 `session/new` RPC
- `setModel` 调 `session/set_model`（OpenCode 优化）
- `prompt` 内 `drainLateBuffers` 最多 6s 静默 / 250ms quiet，处理 5 类 `sessionUpdate`：
  - `agent_message_chunk` → `AgentMessage{type:'text'}`
  - `agent_thought_chunk` → `AgentMessage{type:'reasoning'}`
  - `tool_call` → `AgentMessage{type:'tool_call'}`
  - `tool_call_update` → 可能是新结果或更新现有
  - `plan` → `AgentMessage{type:'plan'}`
  - `usage_update` → `AgentMessage{type:'usage'}`
- `cancelPrompt` 调 `session/cancel` notification
- 在 `prompt` 结束时捕获 `stopReason` + `usage` emit `turn_complete` + `usage`
- `handlePermissionRequest` 包装成 `PermissionRequest` 推给上层
- stderr 错误分类 `rate_limit / model_not_found / authentication / quota_exceeded / unknown`

`AcpMessageHandler.ts` 状态机：

- **5 类 `sessionUpdate` 分派**：
  - `agent_message_chunk` / `agent_thought_chunk` → 用 `appendTextChunk` 累积去重（前缀/后缀/重叠 `getSuffixPrefixOverlap`），思考用 `appendReasoningChunk` 256ms 节流带 `streamId`
  - `tool_call` → `deriveToolNameWithSource` + 3 路 input（`rawInput` / `kind+title` / Kimi `extractJsonInputFromContent`）
  - `tool_call_update` → `isStaleDerivedInput` + `hoistDiffContentIntoInput`（Gemini `_meta.kind='add'|'modify'` 提升为 Claude 风格 Write/Edit）
  - `plan` → entries 数组
- **`drainBuffers`** 强制 reasoning → text 顺序
- **`flushReasoning`** 白空块丢弃
- **`normalizeAcpToolContent`**（text 拼接 / diff 对象 / null 兜底）

`AcpStdioTransport.ts` 通用 JSON-RPC 2.0 over stdin/stdout：

- 行缓冲
- 请求/通知/响应/错误处理
- `session/request_permission` 入站 handler

### 1.5 Session 工厂

`cli/src/agent/sessionFactory.ts` 提供两个入口：

```ts
bootstrapSession({cwd, startedBy, ...}): {session, machineId, startedBy, workingDirectory}
bootstrapExistingSession({existingSessionId, cwd, ...})
```

- `buildMachineMetadata` → `{host, cliVersion, capabilities:{terminal}}`
- `buildSessionMetadata` → `{flavor, startedBy, path, worktree, capabilities:{terminal}, preferredPermissionMode, ...}`
- 调 hub REST `POST /cli/sessions`（`hub/src/web/routes/cli.ts:69`）创建或加载
- 默认 `tag = randomUUID()`
- 返回 `ApiSessionClient`（已连上 hub socket.io）

### 1.6 消息队列

`cli/src/api/MessageQueue2.ts`：按 `modeHash` 隔离的 `Promise<EnhancedMode[]>` 队列，CLI 拉取时阻塞等待新元素。

`EnhancedMode` 包装 `mode` + `permissionMode` + 任意 custom meta（如 `customSystemPrompt` / `fallbackModel` / `appendSystemPrompt` / `allowedTools` / `disallowedTools`）。

### 1.7 进程保活

`ApiSessionClient.keepAlive(thinking, mode, runtime?)`（`cli/src/api/apiSession.ts:568`）：

- `socket.volatile.emit('session-alive', {sid, time, thinking, mode, ...})`
- hub 端 `handleSessionAlive`（`hub/src/sync/sessionCache.ts:164`）：
  - 标记 `session.active = true`
  - 维护 `pendingThinkingUntilBySessionId` 15s grace（见 `markMessageQueued`）
  - persist `permissionMode / model / effort / collaborationMode`
  - 触发 `publisher.emit({type:'session-updated', ...})`
  - 节流 10s broadcast

`expireInactive`（5s tick）：

- 30s 无心跳 → `active = false`，emit `session-updated`

`session-end` 事件（CLI 退出时）：

- `hub` 调 `onSweepImmediateQueued`（`messageService.ts:462`）
- 把 `immediate-queued` 消息（无 `scheduled_at`）stamp `invoked_at`
- `scheduled` 行不 stamp，由 `releaseMatureScheduledMessages` 5s tick 接管

### 1.8 权限系统

`cli/src/claude/utils/permissionHandler.ts:BasePermissionHandler`：

- `handleToolCall(name, input)` 调上层注册的 `canCallTool` 回调
- 默认 reject，匹配规则放行
- `Bash(command)` 解析成 `allowedBashLiterals`（精确命令字面量）+ `allowedBashPrefixes`（前缀通配）
- `bypassPermissions` 模式（`--yolo`）→ 默认 allow
- `acceptEdits` 模式 → 对 `descriptor.edit` 类工具（Write/Edit/MultiEdit/NotebookEdit）自动 allow
- `exit_plan_mode` → 注入 `PLAN_FAKE_RESTART` 标记让 Claude 把 plan 输出当实际执行
- `AskUserQuestion` 答案 shape 转换（web 索引键 → Claude 文本键）
- 维护 `pendingRequests`，RPC `RPC_METHODS.Permission` 接收响应

web → hub → CLI 权限请求通路：

1. Web 调 `POST /api/sessions/:id/permissions/:requestId` (`approve` / `deny`)
2. hub `permissionHandler` 转发到 RPC gateway
3. CLI `RpcHandlerManager` 收 `RPC_METHODS.Permission` → `BasePermissionHandler.resolvePendingRequest(id, decision)` → `backend.respondToPermission`
4. 同一 channel 返回 response 给 web

### 1.9 终止 / 切换模式

`RPC_METHODS.KillSession`：

- `registerKillSessionHandler` 注册
- 调 `process.exit(0)` 或子进程 `kill`

`RPC_METHODS.LocalHandoff`（web 切到 local）：

- 调 `session.onUserMessage` 推送 `MESSAGE_LOCAL_HANDOFF` 标记
- agent 知道转回本地

`RPC_METHODS.Switch`（local 切到 remote）：

- 反向

`MESSAGE_LOCAL_HANDOFF` 是 `claudeSession` 内部的特殊 token，agent 看到后走 cleanup 路径（不写入 SDK prompt）。

---

## 2. HAPI 怎么获得会话消息

### 2.1 CLI 出口

`ApiSessionClient.sendClaudeSessionMessage(body)`（`cli/src/api/apiSession.ts:458`）：

```ts
if (isExternalUserMessage(body)) {
    content = { role:'user', content:{type:'text', text, attachments?}, meta:{sentFrom:'cli'} }
} else {
    content = { role:'agent', content:{type:'output', data: body}, meta:{sentFrom:'cli'} }
}
this.socket.emit('message', { sid, message: content })
```

`isExternalUserMessage` 过滤：

- `type !== 'user'` → false
- 4 个 XML 前缀（`<task-notification>` / `<command-name>` / `<local-command-caveat>` / `<system-reminder>`）→ false
- `isSidechain === true` → false
- `isMeta === true` → false

`type === 'summary'` 时同步调 `updateMetadata` 更新会话标题。

`ApiSessionClient.sendAgentMessage(body)`（用于多 agent 路径）：

```ts
content = { role:'agent', content:{ type: AGENT_MESSAGE_PAYLOAD_TYPE, data: body }, meta:{sentFrom:'cli'} }
```

`AGENT_MESSAGE_PAYLOAD_TYPE` 在 `shared/src/modes.ts` 中定义（值为 `'agent'`），与 `output` 区分。

`ApiSessionClient.sendUserMessage(text, meta?)`：

- 来自 `MESSAGE_USER` 内部 token（slash command 自己 emit）

`ApiSessionClient.sendSessionEvent(event)`：

- `{ type:'switch' | 'message' | 'permission-mode-changed' | 'ready' }`
- 包装成 `{role:'agent', content:{id, type:'event', data:event}}`

`ApiSessionClient.keepAlive(...)`：见 1.7

`ApiSessionClient.emitMessagesConsumed(localIds, options?)`：

- CLI 把已 dispatch 给 agent 的 localId 列表上报给 hub
- hub 调 `store.messages.markMessagesInvoked` stamp `invoked_at`
- `clearQueuedThinkingGrace:true` 选项让 hub 立即结束 15s grace（仅在同步处理时使用）

### 2.2 Hub 接收与持久化

`hub/src/socket/handlers/cli/sessionHandlers.ts` 注册所有 `socket.on('xxx', ...)`：

`socket.on('message', data)`：

```ts
const parsed = messageSchema.safeParse(data)
// messageSchema: { sid, message: string|unknown, localId? }
// 字符串时尝试 JSON.parse → content
```

- `isRedundantGoalStatusEventContent(content)` 过滤（`Goal cleared` / `Goal active...` 等）
- `store.messages.addMessage(sid, content, localId)` 落盘
  - 无 `localId` 时立即 `invoked_at = now`（无 ack 路径）
  - 有 `localId` 时 `invoked_at = NULL`，等 CLI ack
  - `scheduledAt + !localId` 抛错
- `shouldRecordSessionActivity(content)` → `onSessionActivity`
- **旁路抽取**：
  - `extractTodoWriteTodosFromMessageContent` → `setSessionTodos`
  - `extractTeamStateFromMessageContent` + `applyTeamStateDelta` → `setSessionTeamState`
  - `extractBackgroundTaskDelta` → 回调
- **广播**：
  - socket `to('session:'+sid)` emit `{t:'new-message'}` 给其它 CLI
  - `onWebappEvent` emit `{type:'message-received'}` 给 SSE

`store/messages.ts`（`addMessage`）：

```ts
const seq = nextSequenceForSession(...)
INSERT INTO messages (id, session_id, seq, local_id, content, created_at, invoked_at, scheduled_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
```

`getMessagesByPosition(sessionId, limit, before?)`：

```sql
SELECT ... FROM messages
WHERE session_id = ? AND (invoked_at IS NULL OR invoked_at <= ?) ...
ORDER BY COALESCE(invoked_at, created_at) DESC, seq DESC
LIMIT ?
```

`getMatureScheduledMessages(now)`：

```sql
WHERE scheduled_at IS NOT NULL AND scheduled_at <= ? AND invoked_at IS NULL
```

`markMessagesInvoked(sessionId, localIds, invokedAt)` first-write-wins：

```sql
UPDATE messages SET invoked_at = ?
WHERE session_id = ? AND local_id IN (...) AND invoked_at IS NULL
```

`mergeSessionMessages(oldSid, newSid)` 会话合并：处理 localId 冲突。

### 2.3 Hub → 其它 CLI 广播

sessionHandlers 调 `io.of('/cli').to('session:'+sid).emit('update', {...})`（`hub/src/socket/server.ts` 启的 `cliNs`）。

`io.to(room)` 只发给同 namespace 同 room 的 CLI 客户端。每个 CLI 一开始握手时 `socket.join('session:'+sessionId)`（`hub/src/socket/handlers/cli/index.ts:registerCliHandlers`）。

CLI 端 `ApiSessionClient` 收 `update`：

```ts
socket.on('update', (data) => {
    if (data.body.t === 'new-message') handleIncomingMessage(data.body.message)
    if (data.body.t === 'cancel-queued-message') { ack?.({removed: cancelCb(data.body.localId)}) }
    if (data.body.t === 'update-session') apply metadata/agentState version check
})
```

`handleIncomingMessage`（`cli/src/api/apiSession.ts:358`）：

1. `incomingFilter.accept({id, seq})` 去重（id 优先 LRU 256，seq 兜底）
2. `UserMessageSchema.safeParse(content)`：
   - 成功 → `enqueueUserMessage`（CLI 真消费）
   - 失败 → `emit('message', content)`（agent 透传）

`backfillIfNeeded` 重连 backfill：

- `axios.get('/cli/sessions/:id/messages?afterSeq=cursor&limit=200')`
- 循环直到 `messages.length === 0` 或 cursor 不再推进
- `backfillInFlight` Promise 防重入

### 2.4 Hub → Web SSE 广播

`EventPublisher.emit(event)`（`hub/src/sync/eventPublisher.ts`）→ 解析 namespace → 调 listeners + `sseManager.broadcast`。

`SSE` 端点（`hub/src/web/routes/events.ts:42`）：

```
GET /events?token=...&all=true&sessionId=...&machineId=...&visibility=visible
```

`sseManager.subscribe({id, namespace, all, sessionId, machineId, visibility, send, sendHeartbeat})`：

- 写 `connection-changed {subscriptionId}` 立刻确认
- 每 30s 心跳 `{type:'heartbeat', data:{timestamp}}`
- `shouldSend(connection, event)` 过滤规则：
  - namespace 必须匹配
  - `all=true` 或 `sessionId === event.sessionId` 或 `machineId === event.machineId`
  - `message-received` 必须订阅该 sessionId
- `c.req.raw.signal.addEventListener('abort', ...)` 清理订阅

`POST /visibility`：`visibilityTracker.setVisibility(subscriptionId, namespace, state)` 用来通知 hub tab 是否在前台，影响后端节流策略。

### 2.5 Web 端 REST 历史拉取

`web/src/lib/message-window-store.ts` 是核心 store：

- 状态：`{messages, pending, pendingCount, hasMore, oldestPositionAt, oldestPositionSeq, isLoading, warning, atBottom}`
- `getMessages`（`hub/src/web/routes/sessions.ts`）：`GET /api/sessions/:id/messages?beforeAt=&beforeSeq=&limit=`

`fetchLatestMessages(api, sessionId)`：

1. `beginAsyncGeneration('latest', {isLoading:true})` 拿到 generation 标记
2. 调 `api.getMessages(sessionId, {limit: PAGE_SIZE=50})`
3. `atBottom=true` 时 → `backfillColdLoadMessages` 多页拉直到 ≥ 50 条 regular
4. `atBottom=false` 时 → 走 `mergeIntoPending`（agent 消息直接显示，user 消息进 pending）
5. `updateStateForGeneration` 比对 generation 防过期回写

`fetchOlderMessages(api, sessionId)`：

- `composite cursor = (oldestPositionAt, oldestPositionSeq)` 防 seq 漂移
- `beforeAt + beforeSeq` 双键分页

`trimPreservingQueued(messages, limit, mode)`：

- queued 行（`invokedAt == null`）必须保留
- agent run 行（`isCodexAgentRunMessage`）额外 `AGENT_RUN_WINDOW_SIZE=800` 预算
- regular 行 `VISIBLE_WINDOW_SIZE=400` 预算

`mergeMessages`：`O(n+m)` 合并去重，按 `(invokedAt ?? createdAt, seq)` 排序。

`getMessagePositionAt(m)`：`invokedAt ?? createdAt`（位置 key）。

`ingestIncomingMessages(sessionId, incoming)`（SSE 触发）：

- `atBottom=true` → 直接 merge 进 `messages`
- `atBottom=false` → 拆分 agent/user，agent 直接显示，user 进 `pending`

`markMessagesConsumed(sessionId, localIds, invokedAt)`（CLI ack）：

- queued → `status='sent'` + `invokedAt`
- 把 `consumedFromPending` migrate 进 `messages` 列表
- 重排 by position

`removeOptimisticMessage(sessionId, localId)`（cancel 时）：

- 同时匹配 `localId === id` 和 `localId === localId`
- 立刻从 `messages` 和 `pending` 移除

`appendOptimisticMessage`（local send）：

- 立刻插入 + `atBottom=true` + 清空 pending 同 id

`updateMessageStatus(sessionId, localId, status)`（`status: 'sending' | 'sent' | 'failed'`）：

- 同时更新 `messages` + `pending`

Throttle 与持久化：

- `NOTIFY_THROTTLE_MS=150`（rAF 节流通知 React 订阅）
- `PERSIST_THROTTLE_MS=200`（sessionStorage 持久化）
- `STORAGE_KEY_PREFIX='hapi:message-window:v1:'`

### 2.6 SSE 客户端重连

`web/src/hooks/useSSE.ts:useSSE`：

- `EventSource` 连 `/api/events?token=&visibility=...`
- `RECONNECT_BASE_DELAY_MS=1s`、`RECONNECT_MAX_DELAY_MS=30s` 指数退避
- `HEARTBEAT_STALE_MS=90s` + watchdog 10s
- visibility 切换回 visible 时立即检测 heartbeat 是否过期
- `INVALIDATION_BATCH_MS=16` 把 TanStack Query 失效请求 batch 一帧
- `MESSAGE_STREAM_EVENT_TYPES` = `{message-received, messages-consumed, message-cancelled, scheduled-matured}`

`handleSyncEvent` 分派：

- `message-received` → `ingestIncomingMessages(sessionId, [event.message])`
- `messages-consumed` → `markMessagesConsumed(sessionId, localIds, invokedAt)`
- `message-cancelled` → `removeOptimisticMessage(sessionId, messageId)`
- `scheduled-matured` → `queueSessionListInvalidation`
- `session-added/updated/removed` → `setQueryData` patch session 列表
- `machine-updated` → `upsertMachine/removeMachine`
- `connection-changed` → 存 `subscriptionId`
- `heartbeat` → 仅刷新 `lastActivityAt`
- `toast` → `onToast(event)`

`useSSE` 返回 `{subscriptionId}`。

`upsertSessionSummary` 写 `queryKeys.sessions` cache（避免 refetch）。

`patchSessionDetail` / `patchSessionSummary`：patch 不命中时降级到 `invalidateQueries`。

### 2.7 消息状态机

| 状态 | 字段 | 何时进入 | 何时离开 |
|------|------|----------|----------|
| `sending` | status | 用户发送瞬间 | CLI ack `messages-consumed` |
| `sent` | status | CLI ack 到达 | 不会离开（直到被 cancel） |
| `failed` | status | send API 失败 | 不会离开 |
| queued | `invokedAt == null` | queued in `messageQueue` | CLI 真正消费 |
| invoked | `invokedAt != null` | CLI ack | 不会离开 |
| cancelled | DB 中 row 删除 | 用户 cancel | — |
| scheduled | `scheduledAt > now` | 用户 schedule 消息 | `releaseMatureScheduledMessages` 5s tick |
| mature-scheduled | `scheduledAt <= now && invokedAt == null` | tick 触发 | CLI ack |

取消流程（`messageService.cancelQueuedMessage`）：

1. `lookupQueuedMessage` 三态：`absent` / `invoked` / `queued`
2. `future-scheduled` → 短路直接 DELETE + emit `message-cancelled`
3. `cliCount === 0`（CLI 不在 room）→ 立即 DELETE + recheck 处理 race
4. `requestCliCancelAck`（500ms）→ CLI 返回 `removed/not-found/timeout`
5. `not-found/timeout` → stamp `invoked_at`（status 变 sent） + emit `messages-consumed`（让 web 移出 floating bar）
6. `removed` → DELETE + emit `message-cancelled`

Scheduled release 5s tick（`messageService.releaseMatureScheduledMessages`）：

- `getMatureScheduledMessages(now)` 找到期
- emit 给 CLI（`io.to('session:').emit('update', {t:'new-message'})`）
- **不** stamp `invoked_at`（等 CLI ack）
- 记录 `scheduledMatureNotifiedLocalIds` 防重复发
- 5s 内 schedule 不会重复触发 ack 不到的场景

Session end 时（`session-end` socket event）：

- `onSweepImmediateQueued` → `sweepImmediateQueuedOnSessionEnd`
- 把所有 `immediate-queued`（无 `scheduled_at`）stamp `invoked_at` + emit `messages-consumed`
- `scheduled` 行**不** stamp（由 mature-scan 接管）

### 2.8 旁路数据流

#### Todos

- CLI 解析 `TodoWrite` tool 调 → 提取 todos
- `extractTodoWriteTodosFromMessageContent` → `setSessionTodos(sessionId, todos, createdAt, namespace)`
- `session.todos` 推到 web 侧（`Session.todos` 字段）
- `SessionCache.refreshSession` 时若 `stored.todos === null` 从最近 200 条消息 backfill

#### Team state

- CLI 解析 TeamCreate/TeamDelete/SendMessage 等 team 相关 tool
- `extractTeamStateFromMessageContent` + `applyTeamStateDelta` → `setSessionTeamState`
- Web 渲染 `TeamPanel`

#### Background tasks

- CLI 解析 spawn_agent / wait_agent 等
- `extractBackgroundTaskDelta` → 调 `onBackgroundTaskDelta`
- `sessionCache.applyBackgroundTaskDelta` 维护 `session.backgroundTaskCount`
- Web `SessionHeader` 显示在状态栏

#### Versions

- `metadataVersion` / `agentStateVersion` 是单调递增整数
- CLI 发 `update-metadata` / `update-state` 时带 `expectedVersion`
- hub `applyVersionedAck` 比对：
  - `success` → 应用
  - `version-mismatch` → 返回最新版本，CLI 重试
  - `error` → 抛错

#### Capabilities

- CLI 上报 `MachineMetadata.capabilities.terminal`（`isRemoteTerminalSupported`）
- web 用 `isRemoteTerminalSupported` 决定是否显示 terminal 入口

---

## 3. HAPI 怎么处理会话消息为网页

### 3.1 入口

`web/src/components/SessionChat.tsx:SessionChat` 是单 session chat 视图根组件，接收 props：

```ts
{
    api, session, messages, pendingMessages?,
    messagesWarning, hasMoreMessages, isLoadingMessages, isLoadingMoreMessages,
    isSending, pendingCount, messagesVersion,
    onBack, onRefresh, onLoadMore,
    onSend, onFlushPending, onAtBottomChange, onRetryMessage?,
    autocompleteSuggestions?, availableSlashCommands?
}
```

主流程（`SessionChat.tsx:343-430`）：

1. `visibleMessages = messages.filter(m => !isQueuedForInvocation(m))`（queued 进 floating bar）
2. `normalizedMessages` = `useMemo(() => messages.map(normalizeDecryptedMessage))`，带 `normalizedCacheRef` 缓存
3. `reduced` = `reduceChatBlocks(normalized, session.agentState, {goalStateMessages})`
4. `reconciled` = `reconcileChatBlocks(reduced.blocks, blocksByIdRef.current)`
5. `visibleBlocks` = `buildVisibleChatBlocks(reconciled.blocks, {hasMoreMessages, previousGroups})`
6. `outlineItems` = `buildConversationOutline(reconciled.blocks)`
7. `runtime` = `useHappyRuntime({session, blocks, isSending, isRunning, onSend, onAbort, attachmentAdapter})`
8. 渲染：`<AssistantRuntimeProvider runtime={runtime}><HappyThread ... /><HappyComposer ... /></AssistantRuntimeProvider>`

### 3.2 归一化

`web/src/chat/normalize.ts:normalizeDecryptedMessage(message)`（76 行）：

```ts
const record = unwrapRoleWrappedRecordEnvelope(message.content)
```

`unwrapRoleWrappedRecordEnvelope`（`shared/src/messages.ts:21`）支持 3 种信封：

1. `value` 本身是 `{role, content, meta?}`
2. `value.message` 是 `{role, content, ...}`
3. `value.data.message` 或 `value.payload.message` 是 `{role, content, ...}`

派发：

- `record.role === 'user'` → `normalizeUserRecord` → 文本+attachments
- `record.role === 'agent'` → `isSkippableAgentContent` 检查（meta/compact-summary/non-visible 跳过）→ `normalizeAgentRecord`
- `record.role === 'agent' && content.type === AGENT_MESSAGE_PAYLOAD_TYPE === 'agent'` → Codex/Gemini/Cursor 走另条路径
- 都不匹配 → fallback 文本块

`normalizeUserRecord`（`web/src/chat/normalizeUser.ts:30`）：

- 字符串 content → `{role:'user', content:{type:'text', text}}`
- `{type:'text', text, attachments?}` → 同上 + 解析 attachments
- 其它 → null

`normalizeAgentRecord`（`web/src/chat/normalizeAgent.ts:422`，767 行）：

按 `content.type` 派发：

| `content.type` | 处理 | 输出 |
|----------------|------|------|
| `'output'` | 包 Claude JSONL | `normalizeAssistantOutput` / `normalizeUserOutput` / `summary` / `api-error` / `turn-duration` / `microcompact` / `compact` |
| `'event'` | `content.data` | `role:'event'` |
| `AGENT_MESSAGE_PAYLOAD_TYPE` | 包 Codex/Gemini 事件 | `agent-run-start/update/trace` / `generated-image` / `message` / `reasoning` / `context_compacted` / `token_count` / `thread_goal_*` / `tool-call` / `tool-call-result` / `plan_update` |

`isSkippableAgentContent`（`normalizeAgent.ts:410`）：

- `data.isMeta === true` → skip
- `data.isCompactSummary === true` → skip
- `!isClaudeChatVisibleMessage({type, subtype})` → skip（`shared/src/messages.ts:41`）
  - `rate_limit_event` 永远不显示
  - `system` 只显示 `api_error / turn_duration / microcompact_boundary / compact_boundary` 4 类
  - 其它 type 全部显示

`normalizeAssistantOutput`（`normalizeAgent.ts:219`）：

- 字符串 content → text 块
- 数组 content → 遍历分派 text / thinking / tool_use
- 提取 `message.usage`（input_tokens / output_tokens / cache_* / context_window / service_tier）
- `isSidechain` 保留

`normalizeUserOutput`（`normalizeAgent.ts:283`）：

- sidechain + 字符串 → `role:'agent', content:[{type:'sidechain', uuid, parentUUID, prompt}]`
- non-sidechain + 数组全 text → `role:'user', content:{type:'text', text}`
- 数组 content 含 `tool_result` → `role:'agent', content:[{type:'tool-result', ...}]`
- `block.permissions` → `ToolResultPermission`

`normalizeCodexTokenUsage`（`normalizeAgent.ts:54`）：

- 优先 `info.last` > `info.total`（Codex `last` 是当前轮，匹配 context bar）
- `inputTokens` + `outputTokens` 必填否则 null
- `cachedInputTokens` 提取但 `context_tokens` 用 `info.contextTokens` 避免双计

`parseCodexReviewMessage`（`normalizeAgent.ts:209`）：

- 文本以 `{` 开头 `}` 结尾 → `JSON.parse` → `normalizeCodexReviewJson`
- `findings` 数组 / `overall_correctness` / `overall_explanation` / `overall_confidence_score` 标记
- `findings[].code_location.line_range` 解析为 `lineStart` / `lineEnd`

`parseMessageAsEvent`（`web/src/chat/reducerEvents.ts:25`）：

- 解析 `Claude AI usage limit reached|<ts>|<limitType>` 和 `Claude AI usage limit warning|<ts>|<pct>|<limitType>` 两种文本
- 转 `{type:'limit-reached', endsAt, limitType}` / `{type:'limit-warning', utilization, endsAt, limitType}`

### 3.3 父子链重建（tracer）

`web/src/chat/tracer.ts:traceMessages(messages)`（124 行）：

1. **预扫**：收集 `promptToTaskId: Map<prompt, message.id>`（Task/Agent 工具的 prompt 文本作为 key）
2. **遍历**：
   - 非 sidechain → 直接 push
   - sidechain + agent + content.type='sidechain' → 用 `promptToTaskId.get(content.prompt)` 匹配 sidechainId
   - 匹配到 → push + 递归处理 orphan
   - sidechain + parentUUID → 找 parent 的 sidechainId
   - parent 找不到 → push 到 `orphanMessages[parentUuid]`，等 parent 到达时回收
   - sidechain + 无 parent + 无 prompt 匹配 → 顶 push
3. **orphan 处理**（`processOrphans`）：parent 到达时回收全部 orphan 链

返回 `TracedMessage = NormalizedMessage & {sidechainId?}`，供 `reducer.ts` 分组：

```ts
const groups = new Map<string, TracedMessage[]>()
const root: TracedMessage[] = []
for (const m of traced) {
    if (m.sidechainId) groups.get(m.sidechainId).push(m)
    else root.push(m)
}
```

### 3.4 时间线 reducer

`web/src/chat/reducerTimeline.ts:reduceTimeline(messages, context)`（952 行）：

主循环按 `msg.role` 分派：

#### `role:'event'`

- `content.type === 'ready'` → `hasReadyEvent = true`，跳过
- `content.type === 'token-count'` → 跳过（仅记录）
- `content.type === 'turn-duration'` → 找 targetId 对应 block，set `durationMs`
- `content.type === 'agent-run-start/update/trace'` → 复杂 subagent 块处理：
  - 计算 `cardId`（从 `event.cardId` 或 `codex-agent:<agentId>` fallback）
  - 已有 `cardId` 为 fallback → 升级为 explicit（merge fallback → explicit）
  - `fingerprint = getAgentRunFingerprint(event)`（summary / input.message / input.items[].text）
  - 调 `ensureAgentRunBlock` 创建 `CodexAgent` 类型 tool 块
  - start → `agentStatus: 'running'`，patch input
  - update → 状态机映射 `completed/error/running/pending`
  - trace → 推到 `agentRunTraceMessagesByCardId[cardId]`，递归 reduce 嵌套时间线
- 其它 event → push `agent-event` block

#### `role:'user'`

- `isCliOutputText(text, meta)`（`reducerCliOutput.ts:25`）：
  - 条件：`meta.sentFrom === 'cli'` 且 text 包含 `<local-command-*>` / `<command-*>` 标签
  - 命中 → push `cli-output` block（合并相邻的 command-name + stdout）
- 否则 push `user-text` block

#### `role:'agent'`

预扫（`reducerTimeline.ts:424`）：收集 `injectedTurnUuids`（sidechain prompts UUID 集合），用于过滤 sentinel 自动回复。

遍历 `msg.content` 数组：

- **text**：
  - 长度 1 + parentUUID 命中 injectedTurnUuids + 文本等于 `No response requested.` / `No response requested` → 跳过
  - 等于 `taskToolCall.prompt`（Task/Agent 工具的 prompt 文本）→ 跳过（已在工具卡显示）
  - `isCliOutputText` → push `cli-output`
  - 否则 push `agent-text`（id = `${msg.id}:${idx}`）

- **generated-image**：push `generated-image` block

- **reasoning**：
  - 256ms 节流（`streamId`）合并到同一个 `agent-reasoning` block
  - new streamId → push 新 block

- **codex-review**：push `codex-review` block

- **summary**：push `agent-event {type:'message', message:summary}`

- **tool-call**：
  - `mcp__hapi__change_title` / `hapi__change_title` → push `agent-event {type:'title-changed', title}`（不创建 tool 块）
  - 调 `context.permissionsById.get(c.id)?.permission` 合并权限状态
  - 调 `ensureToolBlock(blocks, toolBlocksById, c.id, ...)` 维护 tool 块：
    - 已有块：合并（早 createdAt / permission 状态迁移 / name 去 placeholder / input / description / durationMs / usage / model）
    - 新块：state 推断（`pending` / `error` / `running`）
  - `isSubagentToolName(c.name)`（Task/Agent/CodexAgent 等）→ 调 `reduceTimeline` 递归处理 sidechain children

- **tool-result**：
  - title-change tool → 跳过
  - 合并 `permissionFromResult`（`block.permissions`）和 `permissionEntry`（agentState.requests/completedRequests）
  - 调 `ensureToolBlock(blocks, toolBlocksById, c.tool_use_id, ...)`
  - 设置 `result / completedAt / state（completed/error）`

- **sidechain**：
  - 提取 `<task-notification><summary>...</summary></task-notification>` 文本 → push `agent-event {type:'message', message:summary}`
  - 跳过 prompt 文本（已在父 Task 工具卡或 sidechain 中显示）

**主 reducer 串联**（`reducer.ts:92-188`）：

```ts
const traced = traceMessages(normalized)  // 父子链
const groups = new Map<string, TracedMessage[]>()
const root: TracedMessage[] = []
for (const m of traced) (m.sidechainId ? groups : root).push(m)

const reducerContext = { permissionsById, groups, consumedGroupIds, titleChangesByToolUseId, emittedTitleChangeToolUseIds }
const rootResult = reduceTimeline(root, reducerContext)
```

**Permission-only tool 块**（`reducer.ts:128-162`）：

- 收集 `agentState.completedRequests` + `requests` 进 `permissionsById`
- 遍历 `permissionsById`，跳过 `toolIdsInMessages` 中已存在（说明已有 tool 块）和 `rootResult.toolBlocksById` 中已有
- 对没有对应 tool_use/tool_result 的权限（只在 agentState 中），单独创建 tool 块显示为「权限-only」卡片
- `oldestMessageTime` 判断：旧于当前视图最早消息的权限跳过（避免在加载新页时混入旧卡）

**Latest usage 计算**（`reducer.ts:165-180`）：

- 反向遍历 `normalized`，找第一个 `msg.usage && scope_role !== 'child'`
- 算 `contextSize = context_tokens ?? cache_creation + cache_read + input_tokens`
- 输出 `latestUsage`（含 contextWindow）

**Output 后处理**（`reducer.ts:182-187`）：

```ts
return {
    blocks: filterSilentGoalBlocks(dedupeAgentEvents(foldApiErrorEvents(rootResult.blocks))),
    hasReadyEvent,
    latestUsage,
    latestGoal: getLatestThreadGoal(...)
}
```

`getLatestThreadGoal`：

- 反向遍历 normalized
- 用户消息非 `/goal` → `sawNewerNonGoalUserMessage = true`
- 事件 `thread-goal-cleared` → return null
- 事件 `thread-goal-updated` → 如果 `goal.status === 'complete' && sawNewerNonGoalUserMessage` → return null；否则 return goal
- 用于「goal 已完成后用户又发了新消息就不显示」的语义

`filterSilentGoalBlocks`：递归隐藏 `thread-goal-updated` / `thread-goal-cleared` / `Goal active...` / `Goal cleared` 等 system event block。

`dedupeAgentEvents`（`reducerEvents.ts:41`）：

- 连续相同 `title-changed` 标题 → 去重
- 连续相同 `message` 文本 → 去重（且和上一个 title-changed 相同也去重）
- 其它 event → JSON.stringify 比较

`foldApiErrorEvents`（`reducerEvents.ts:104`）：

- 连续 `api-error` event → 只保留最后一个

### 3.5 工具去重与权限合并

`web/src/chat/reducerTools.ts`：

`getPermissions(agentState)`（`reducerTools.ts:10`）：

- 遍历 `agentState.completedRequests` → `ToolPermission {status: entry.status, ...}`
- 遍历 `agentState.requests`（不重复） → `ToolPermission {status:'pending'}`
- 返回 `Map<id, PermissionEntry>`

`ensureToolBlock(blocks, toolBlocksById, id, seed)`（`reducerTools.ts:53`）：

- 已存在 → 合并 seed（保留最早 createdAt / permission 状态迁移 / name 去 placeholder / input / description / durationMs / usage / model）
- 不存在 → 创建新 `ToolCallBlock {kind:'tool-call', id, tool:ChatToolCall, children:[], ...}`

`collectToolIdsFromMessages(messages)`：所有 `tool-call.id` + `tool-result.tool_use_id` 的并集，用于判断「权限是否已有对应 tool 块」。

`collectTitleChanges(messages)`：找 `mcp__hapi__change_title` 工具的 `title` 参数，`Map<tool_use_id, title>`。

`extractTitleFromChangeTitleInput(input)` / `isChangeTitleToolName(name)`：title-change 工具识别。

### 3.6 Block 列表 reconcile

`web/src/chat/reconcile.ts:reconcileChatBlocks(nextBlocks, prevById)`（256 行）：

目的：在 SSE 推新 message 时，引用稳定性让 React 复用之前的 block 对象，避免不必要 re-render。

```ts
function reconcileBlockList(blocks, prevById) {
    return blocks.map(b => reconcileBlock(b, prevById))
}

function reconcileBlock(block, prevById) {
    const prev = prevById.get(block.id)
    if (block.kind === 'tool-call') {
        // 递归 reconcile children
        const nextChildren = reconcileBlockList(block.children, prevById)
        // 用 areToolCallsEqual 比较 prev vs nextBlock（含 children）
        // 字段级比较：localId / createdAt / meta / tool.{id,name,state,input,result,description,createdAt,startedAt,completedAt,permission(深比)}
        // 相等 → 返回 prev；不等 → 返回 nextBlock
    }
    // 其它 block.kind 走 areXxxBlocksEqual 深比
    return ... prev
}
```

字段级相等比较函数（`reconcile.ts:26-178`）：

- `arePermissionsEqual`：id / status / reason / mode / decision / date / createdAt / completedAt / allowedTools（数组深比）/ answers（按 key + value 深比）
- `areAgentEventsEqual`：JSON.stringify(event)（按 type 字段特殊前缀）
- `areUserTextBlocksEqual` / `areAgentTextBlocksEqual` / `areAgentReasoningBlocksEqual` / `areCliOutputBlocksEqual` / `areGeneratedImageBlocksEqual` / `areCodexReviewBlocksEqual` / `areAgentEventBlocksEqual`：字段逐一比较

返回 `{blocks, byId}`，外层把 `byId` 存 `blocksByIdRef.current` 供下一轮 reconcile。

### 3.7 工具分组

`web/src/chat/toolGroups.ts:buildVisibleChatBlocks(blocks, options)`（278 行）：

将连续的「可分组」`tool-call` 块合并成 `tool-group` 块。判定：

`isEligibleForToolGrouping(block)`（`toolGroups.ts:199`）：

- 排除 `isSubagentToolName`（Task/Agent/CodexAgent 不分组，它们已经有自己的子块）
- 排除 `PLAN_TOOL_NAMES`（TodoWrite / update_plan / ExitPlanMode / exit_plan_mode / CodexReasoning）
- 排除 `MILESTONE_TOOL_NAMES`（Task / Agent / CodexAgent / TeamCreate / TeamDelete / SendMessage / Skill / spawn_agent / send_input / resume_agent / wait_agent / close_agent）
- 排除 `INTERACTIVE_TOOL_NAMES`（CodexPermission）
- 排除 `permission?.status === 'pending'`（待用户响应的不折叠）
- 排除 `AskUserQuestion` / `RequestUserInput` 工具

主循环（`toolGroups.ts:236-275`）：

- 扫 `blocks` 列表，遇到合格 tool-call 就开始攒
- 用 `cursor` 向后找连续合格项
- `tools.length < 2` → 单个 tool-call 单独显示
- `>= 2` → 创建 `ToolGroupBlock`：
  - `id = createToolGroupId(tools, needsOlderHistory, previousGroups)`（用 previousGroups 保证分组跨多次 render 稳定）
  - `firstToolId` / `lastToolId` 方便 outline
  - `summary = summarizeToolGroup(tools)`（6 类 kind 计数、fileTargets / commandTargets / searchTargets / urlTargets、errorCount / runningCount / pendingCount）
  - `historyState = 'complete' | 'needs-older-history'`
  - `needsOlderHistory = options.hasMoreMessages && startsAtOldestVisibleBoundary`

`getToolGroupActionKind`：

- `Read` / `NotebookRead` → `'read'`
- `Grep` / `Glob` / `LS` → `'search'`
- `Bash` / `CodexBash` / `shell_command` → `'command'`
- `Edit` / `MultiEdit` / `Write` / `NotebookEdit` / `CodexPatch` / `CodexDiff` → `'mutation'`
- `WebFetch` / `WebSearch` → `'web'`
- 其它 → `'other'`

输出 `VisibleChatBlock = ChatBlock | ToolGroupBlock`。

### 3.8 转换为 assistant-ui 消息

`web/src/lib/assistant-runtime.ts:useHappyRuntime`（668 行）：

#### 准备阶段

`aggregateResponseGroups(blocks)`（`assistant-runtime.ts:196-277`）：

- 扫描 blocks，识别「response group」（连续 assistant-role 块，user-text / agent-event / user-source cli-output 视为边界）
- 同 group 内多 turn 块累加 usage / model list / turnCount
- turn 去重：用 CLI-stamped `localId` 优先，否则用 `(model, usage totals, createdAt)` 指纹
- group 跨 ≥ 2 turn 时，把聚合元数据写到 group 第一个 block 的 metadata.custom.turnCount

#### 分配 threadMessageId

`assignThreadMessageIdsWithStableWrappers(blocks, wrapperCache)`（`assistant-runtime.ts:295-313`）：

- 每个 block 计算 `base = ${kind}:${id}`，重复则加 `~N` 后缀
- `wrapperCache: WeakMap<block, {block, threadMessageId}>` 缓存保持稳定

#### 转换（`toThreadMessageLike`）

每种 block.kind 映射成 `@assistant-ui/react` 的 `ThreadMessageLike`：

| `block.kind` | `role` | `content` | `metadata.custom.kind` |
|--------------|--------|-----------|------------------------|
| `user-text` | `user` | `[{type:'text', text}]` | `'user'` |
| `agent-text` | `assistant` | `[{type:'text', text}]` | `'assistant'` |
| `agent-reasoning` | `assistant` | `[{type:'reasoning', text}]` | `'assistant'` |
| `codex-review` | `assistant` | `[{type:'text', text: formatCodexReviewText(review)}]` | `'codex-review'` |
| `agent-event` | `system` | `[{type:'text', text: renderEventLabel(event)}]` | `'event'` |
| `cli-output` | `block.source==='user' ? 'user' : 'assistant'` | `[{type:'text', text}]` | `'cli-output'` |
| `tool-group` | `assistant` | `[{type:'tool-call', toolCallId, toolName:'ToolGroup', argsText:'', artifact:groupBlock}]` | `'tool'` |
| `tool-call` | `assistant` | `[{type:'tool-call', toolCallId, toolName, argsText:safeStringify(input), result, isError, artifact:block}]` | `'tool'` |
| `generated-image` | `assistant` | `[{type:'tool-call', toolCallId, toolName:'GeneratedImage', ...}]` | `'tool'` |

`formatCodexReviewText(review)` 把 `CodexReview` 结构拼成 markdown 文本：

```
Codex review
Overall: <overallCorrectness>

<overallExplanation>

Findings:
- [P<priority>] <title> (<filePath>:<lineStart>-<lineEnd>)
  <body>
```

`useExternalMessageConverter` 是 assistant-ui 的标准 hook，WeakMap 缓存让相同 wrapper 对象不重复转换（性能优化）。

#### Adapter

```ts
const adapter = useMemo(() => ({
    isDisabled: props.isSending || (!props.session.active && !props.allowSendWhenInactive),
    isRunning,
    messages: convertedMessages,
    onNew,
    onCancel,
    adapters: props.attachmentAdapter ? { attachments: props.attachmentAdapter } : undefined,
    unstable_capabilities: { copy: true }
}), [...])
```

`onNew` 处理用户发送：

- `extractMessageContent` 把 `message.attachments` 抽成 `__attachmentMetadata` JSON + 文本
- 调 `resolvePendingSchedule(pendingScheduleRef.current, Date.now())` 算 schedule
- 调 `props.onSendMessage(text, attachments, scheduledAt)`

### 3.9 渲染（HappyThread / HappyComposer）

`web/src/components/AssistantChat/HappyThread.tsx`（777 行）：

- 用 `ThreadPrimitive`（assistant-ui 的原始 thread 组件）
- 内部用 `<HappyAssistantMessage>` / `<HappyUserMessage>` / `<HappySystemMessage>` 替代默认渲染
- 自定义滚动逻辑：
  - `getScrollIntent` 计算 `distanceFromBottom / isNearBottom / isScrollingUp`
  - `captureScrollAnchor` 找到首个在视口里的消息
  - `restoreScrollAnchor` 反向恢复
  - 7 段 `INITIAL_SCROLL_SETTLE_DELAYS_MS` 渐进 settle
- 集成 `OutlinePanel` 跳到指定消息
- 集成 `QueuedMessagesBar`（floating bar）
- 集成 `ScratchlistPanel`
- 集成 `StatusBar`（context bar / model / effort / backgroundTaskCount）

`web/src/components/AssistantChat/HappyComposer.tsx`（40KB）：

- 文本输入 + 附件按钮 + slash command 提示
- 模型切换 / 协作模式 / 权限模式 / effort / 推理深度 下拉
- Schedule 按钮 → `ScheduleTimePicker`（preset / absolute 两种 PendingSchedule）
- voice toggle（与 VoiceBackendSession 联动）
- 切到 remote / terminal / 退出会话 等操作

`web/src/components/AssistantChat/QueuedMessagesBar.tsx`（17KB）：

- 显示 `message-window-store` 的 `pending` 列表
- 取消 / 立即 flush / 编辑回填到 composer
- overflow warning

`web/src/components/AssistantChat/messages/AssistantMessage.tsx` / `UserMessage.tsx` / `SystemMessage.tsx`：

- 各类 message 的具体 UI
- 集成 `ToolCard` 系列（`web/src/components/ToolCard/`）：
  - `Bash.tsx` / `Edit.tsx` / `Read.tsx` / `Write.tsx` / `WebFetch.tsx` / `WebSearch.tsx` / `TodoWrite.tsx` / `Task.tsx` / `Agent.tsx` / `CodexAgent.tsx` / `CodexBash.tsx` / `askUserQuestion.tsx` / `requestUserInput.tsx` 等
- 工具结果区域（diff / image / json / markdown）
- 上下文 bar / 模型 / 推理深度 / 耗时

### 3.10 完整渲染流水线

```
[DB messages]                                (DecryptedMessage[])
   ↓ fetchLatestMessages / SSE ingest
[message-window-store]                       (DecryptedMessage[] + pending)
   ↓ useMemo normalizeDecryptedMessage
[NormalizedMessage[]]                        (chat/types.ts)
   ↓ traceMessages
[TracedMessage[]]                            (带 sidechainId)
   ↓ reduceChatBlocks(reducer.ts)
[ChatBlock[]]                                (text / tool / event / cli-output)
   ↓ reconcileChatBlocks(reconcile.ts)
[ChatBlock[]]                                (引用稳定)
   ↓ buildVisibleChatBlocks(toolGroups.ts)
[VisibleChatBlock[]]                         (含 ToolGroupBlock)
   ↓ useHappyRuntime(assistant-runtime.ts)
[ThreadMessageLike[]]                        (assistant-ui Message)
   ↓ ThreadPrimitive
[HappyThread.tsx]                            (DOM)
```

每一步都是 useMemo 缓存 + reference-stable，ref 大列表 render 时只重画新出现的 block。

---

## 4. 关键设计观察

### 4.1 ID 体系

- **服务端 ID**（`messages.id`）：hub SQLite 主键，跨端稳定
- **客户端 localId**（`messages.local_id`）：web 端发送时随机生成，CLI ack 后回填 `invoked_at`
- **SDK UUID**（`assistant.message.uuid`）：Claude SDK 内部链，web 不持久化但用于父子链
- **incomingFilter LRU 256**：防 SSE 重发 + 重连 backfill 重复消费

### 4.2 顺序保证

- DB 层：单 session 内的 `seq` 单调递增 + `invoked_at OR created_at` 排序
- 跨端：SSE 走 socket.io（单 socket 顺序）+ REST 走 `beforeAt + beforeSeq` 复合游标（防 seq 漂移）
- client：消息窗口 store `mergeMessages` 按 `(invokedAt ?? createdAt, seq)` 排序

### 4.3 可靠性

- `first-write-wins` on `invoked_at` / `metadataVersion` / `agentStateVersion`：`UPDATE ... WHERE invoked_at IS NULL` 模式防重写
- `expectedVersion` ack 协议：CLI 重试时拿到最新版本，应用冲突解决
- `markMessagesInvoked` 失败 → 上抛 500 → web 知道失败 → 留消息在 queued bar
- `cancelQueuedMessage` recheck 防 TOCTOU：CLI 离线 → DELETE 之间 CLI 加入并 markInvoked → 改走 `messages-consumed` 路径
- Hub restart 不丢 scheduled：mature-scan 5s tick 重新 emit（idempotent via `scheduledMatureNotifiedLocalIds`）

### 4.4 性能

- rAF 节流通知（150ms）防 streaming 时 React 过载
- sessionStorage 持久化（200ms 节流）防页面切换丢上下文
- `notifyRafId === -1` sentinel 防双调度
- reconcile 引用稳定 → React 复用 vnode → 不重渲子树
- WeakMap 缓存 `wrapperCache` 防 threadMessageId 漂移
- `mergedTrace.sort` 用 `createdAt` + `id.localeCompare` 双键稳定排序
- `AGENT_RUN_WINDOW_SIZE=800` 单独预算：subagent trace 不会撑爆 regular 窗口

### 4.5 隔离 / 安全

- `cliNs` namespace 解析：`baseToken + :namespace` → `parseAccessToken` + `constantTimeEquals`
- 跨 namespace 访问 session：返回 `access-denied` 而不是 `not-found`（区分两种错）
- SSE `shouldSend` 检查 namespace + sessionId/machineId
- Web JWT HS256 走 `jose.jwtVerify`
- 附件路径在 CLI session `upload/` 目录，`cleanupUploadDir` 在 session-end 清理
- 防御：scheduledAt + attachments 抛错（防 mature-scheduled 引用已删文件）

### 4.6 复杂度最高的几处

1. **`AcpMessageHandler` 状态机**：5 类 `sessionUpdate` 派发 + 文本去重 + 思考节流 + tool_call 提升 + 顺序保证
2. **`reducerTimeline` agent-run 子树**：双层 reduceTimeline 递归 + fingerprint 去重 + merge fallback → explicit cardId
3. **`MessageService.cancelQueuedMessage` 4 阶段**：lookup → 短路 scheduled → cliCount race → 500ms ack + recheck
4. **`message-window-store` 复合游标**：`oldestPositionAt + oldestPositionSeq` + trimPreservingQueued + 多 generation 防过期

### 4.7 调试 / 可观测性

- CLI 端 `logger.debug` 全程
- Hub 端 `console.error` 仅在 catch 路径
- Web 端 `console.error` 在 mutation 失败路径
- 关键 invariant：每条 `addMessage` 必带 `localId`（除非 scheduledAt==null），否则后续 markMessagesInvoked 找不到
- 关键 invariant：所有跨 socket 边界走 Zod 校验
- 测试覆盖：`hub/src/**/*.test.ts`、`cli/src/**/*.test.ts` 较密；`web/` 当前无测试（按 AGENTS.md）

---

## 5. 涉及的关键文件清单

### CLI 启动 / Agent 集成

- `cli/src/index.ts`
- `cli/src/commands/runCli.ts`
- `cli/src/commands/registry.ts`
- `cli/src/commands/claude.ts`
- `cli/src/claude/runClaude.ts`
- `cli/src/claude/loop.ts`
- `cli/src/claude/claudeRemote.ts`
- `cli/src/claude/claudeRemoteLauncher.ts`
- `cli/src/claude/claudeLocalLauncher.ts`
- `cli/src/claude/session.ts`
- `cli/src/claude/hookServer.ts`
- `cli/src/claude/hookSettings.ts`
- `cli/src/claude/happyServer.ts`
- `cli/src/claude/parsers/specialCommands.ts`
- `cli/src/claude/sdk/query.ts`
- `cli/src/claude/sdk/stream.ts`
- `cli/src/claude/sdk/types.ts`
- `cli/src/claude/types.ts`
- `cli/src/claude/utils/sdkToLogConverter.ts`
- `cli/src/claude/utils/permissionHandler.ts`
- `cli/src/agent/AgentRegistry.ts`
- `cli/src/agent/types.ts`
- `cli/src/agent/loopBase.ts`
- `cli/src/agent/sessionFactory.ts`
- `cli/src/agent/permissionAdapter.ts`
- `cli/src/agent/runners/runAgentSession.ts`
- `cli/src/agent/messageConverter.ts`
- `cli/src/agent/backends/acp/AcpSdkBackend.ts`
- `cli/src/agent/backends/acp/AcpMessageHandler.ts`
- `cli/src/agent/backends/acp/AcpStdioTransport.ts`
- `cli/src/agent/backends/acp/constants.ts`

### CLI ↔ Hub 通信

- `cli/src/api/apiSession.ts`
- `cli/src/api/types.ts`
- `cli/src/api/versionedUpdate.ts`
- `cli/src/api/MessageQueue2.ts`
- `cli/src/api/RpcHandlerManager.ts`

### Hub

- `hub/src/socket/server.ts`
- `hub/src/socket/handlers/cli/index.ts`
- `hub/src/socket/handlers/cli/sessionHandlers.ts`
- `hub/src/socket/handlers/cli/terminalHandlers.ts`
- `hub/src/socket/handlers/cli/machineHandlers.ts`
- `hub/src/socket/handlers/cli/rpcHandlers.ts`
- `hub/src/socket/handlers/terminal/index.ts`
- `hub/src/sync/syncEngine.ts`
- `hub/src/sync/sessionCache.ts`
- `hub/src/sync/messageService.ts`
- `hub/src/sync/eventPublisher.ts`
- `hub/src/sync/rpcGateway.ts`
- `hub/src/sync/teams.ts`
- `hub/src/sync/todos.ts`
- `hub/src/sync/backgroundTasks.ts`
- `hub/src/sync/aliveTime.ts`
- `hub/src/store/messages.ts`
- `hub/src/store/sessions.ts`
- `hub/src/sse/sseManager.ts`
- `hub/src/web/routes/events.ts`
- `hub/src/web/routes/cli.ts`
- `hub/src/web/routes/sessions.ts`
- `hub/src/visibility/visibilityTracker.ts`

### Web

- `web/src/api/client.ts`
- `web/src/hooks/useSSE.ts`
- `web/src/lib/message-window-store.ts`
- `web/src/lib/assistant-runtime.ts`
- `web/src/lib/attachmentAdapter.ts`
- `web/src/lib/messages.ts`
- `web/src/lib/sessionResume.ts`
- `web/src/lib/toolInputUtils.ts`
- `web/src/lib/voice-context.ts`
- `web/src/components/SessionChat.tsx`
- `web/src/components/AssistantChat/HappyThread.tsx`
- `web/src/components/AssistantChat/HappyComposer.tsx`
- `web/src/components/AssistantChat/QueuedMessagesBar.tsx`
- `web/src/components/AssistantChat/ScratchlistPanel.tsx`
- `web/src/components/AssistantChat/ScheduleTimePicker.tsx`
- `web/src/components/AssistantChat/StatusBar.tsx`
- `web/src/components/AssistantChat/ComposerButtons.tsx`
- `web/src/components/AssistantChat/claudeEffortOptions.ts`
- `web/src/components/AssistantChat/claudeModelOptions.ts`
- `web/src/components/AssistantChat/codexReasoningEffortOptions.ts`
- `web/src/components/AssistantChat/modelOptions.ts`
- `web/src/components/AssistantChat/messages/AssistantMessage.tsx`
- `web/src/components/AssistantChat/messages/UserMessage.tsx`
- `web/src/components/AssistantChat/messages/SystemMessage.tsx`
- `web/src/components/SessionHeader.tsx`
- `web/src/components/TeamPanel.tsx`
- `web/src/components/ToolCard/*`
- `web/src/chat/normalize.ts`
- `web/src/chat/normalizeAgent.ts`
- `web/src/chat/normalizeUser.ts`
- `web/src/chat/reducer.ts`
- `web/src/chat/reducerTimeline.ts`
- `web/src/chat/reducerTools.ts`
- `web/src/chat/reducerEvents.ts`
- `web/src/chat/reducerCliOutput.ts`
- `web/src/chat/tracer.ts`
- `web/src/chat/reconcile.ts`
- `web/src/chat/toolGroups.ts`
- `web/src/chat/outline.ts`
- `web/src/chat/types.ts`
- `web/src/chat/subagentTool.ts`
- `web/src/chat/presentation.ts`
- `web/src/realtime/*`
- `web/src/utils/terminalSupport.ts`

### Shared

- `shared/src/schemas.ts`
- `shared/src/messages.ts`
- `shared/src/types.ts`
- `shared/src/socket.ts`
- `shared/src/modes.ts`
- `shared/src/apiTypes.ts`
- `shared/src/utils.ts`
