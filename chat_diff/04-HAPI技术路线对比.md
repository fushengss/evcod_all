# HAPI 技术路线对比

## HAPI 总体架构

HAPI 的架构可以概括为：

```text
CLI agent wrapper
  <-> Socket.IO
Hub
  <-> REST / SSE / Socket.IO terminal namespace
Web
```

`参考项目/hapi/AGENTS.md` 中的结构说明也体现了这个路线：CLI 包装 agent，连接 Hub；Hub 提供 HTTP API、Socket.IO、SSE；Web 通过 REST/SSE 展示和控制 session。

与 evcod 的核心区别是：

- evcod 的 core 是本地 Go 后端，自己持有 PTY。
- HAPI 的 Hub 是多端同步中枢，CLI agent 是主要执行端。

## Socket.IO 协议

`参考项目/hapi/shared/src/socket.ts` 定义了类型化 Socket.IO 协议。主要事件包括：

CLI -> server：

- `message`
- `session-alive`
- `messages-consumed`
- `update-state`
- `rpc-register`
- terminal output/ready/exit/error 等

Server -> CLI：

- `update`
- `rpc-request`
- `terminal:open`
- `terminal:write`
- `terminal:resize`
- `terminal:close`

这说明 HAPI 的实时协议比 evcod 的通用 WebSocket event 更“业务化”。它不是只广播 `message.stream`，而是明确区分 CLI 会话心跳、消息消费确认、RPC、远程终端事件。

## Hub 消息处理

`参考项目/hapi/hub/src/socket/handlers/cli/sessionHandlers.ts` 处理 CLI 上报：

- CLI 发送 `message`。
- Hub 解析 JSON。
- Hub 保存消息。
- Hub 向 Web 发送 socket update 和 SSE sync event。
- CLI 发送 `messages-consumed` 时，Hub 标记 queued messages 已被调用。

`参考项目/hapi/hub/src/web/routes/messages.ts` 处理 Web 发送：

- `GET` 分页加载消息。
- `POST` 校验文本和附件。
- 调用 `engine.sendMessage`。
- `DELETE` 可取消 queued message。

`参考项目/hapi/hub/src/sync/messageService.ts` 是 HAPI 消息生命周期的关键。它负责：

- 保存 Web 消息。
- 给消息 localId。
- 处理 queued/scheduled 状态。
- 如果不是未来 scheduled，立即发给 CLI。
- SSE 广播 `message-received`。
- 收到 `messages-consumed` 后设置 `invokedAt`。

## Web SSE 与消息窗口

`参考项目/hapi/web/src/hooks/useSSE.ts` 使用 EventSource 订阅 `/api/events`，带有重连和 watchdog。收到消息事件后，它会更新 query cache 和 message window store。

`参考项目/hapi/web/src/lib/message-window-store.ts` 是 HAPI Web Chat 的重要差异点：

- 有 visible window。
- 有 pending window。
- 有 queued messages。
- 使用 sessionStorage 持久化。
- 用户滚动位置会影响新消息进入 visible 还是 pending。
- `markMessagesConsumed` 根据 localIds 把 queued user messages 转为 sent，并记录 invokedAt。
- trim 时要保留 queued user messages，因为 ack 只携带 localIds。

这套机制让 HAPI 在“远程、多端、延迟、排队、刷新恢复”上更稳。

## SessionChat 渲染

`参考项目/hapi/web/src/components/SessionChat.tsx` 中，消息会经过：

- `normalizeDecryptedMessage`
- `reduceChatBlocks`
- `reconcileChatBlocks`
- `buildVisibleChatBlocks`

再交给 assistant-ui runtime、composer、queued messages bar、模型/权限控制等 UI。

它的 Chat 渲染不是简单按 message 数组 map，而是把历史窗口、pending、queued、agent blocks 组合成最终可见 blocks。

## HAPI 远程终端

HAPI 也支持 terminal route。参考路径：

- `参考项目/hapi/web/src/routes/sessions/terminal.tsx`
- `参考项目/hapi/web/src/hooks/useTerminalSocket.ts`
- `参考项目/hapi/shared/src/socket.ts`

它的 terminal 通道是 Socket.IO terminal namespace：

- Web 请求 `terminal:open`。
- CLI 侧创建或连接 terminal。
- Web 发送 `terminal:write` / `terminal:resize`。
- CLI 回传 `terminal:output`。

这与 evcod 的 Go core 持有 PTY 不同。evcod 是 core 直接 `/api/terminal/panes/{id}/input` 写 PTY，`terminalOutput` 广播给 xterm；HAPI 更像 Hub 在 Web 与 CLI terminal 能力之间转发。

## 与 evcod 的关键对比

| 维度 | evcod | HAPI |
| --- | --- | --- |
| 后端中心 | Go core，统一 Chat/PTY/session | Hub，统一 CLI/Web/DB/SSE/Socket.IO |
| 执行端 | warp/native agent/opencode | CLI wrapper agent |
| Web 实时 | `/ws/rpc` 广播事件 | SSE `/api/events` + Socket.IO |
| CLI 实时 | `/ws/relay` | Socket.IO typed protocol |
| 用户消息生命周期 | user message + `turn.requested` | localId + queued/scheduled + `messages-consumed` + invokedAt |
| 控制互斥 | `AgentSession.lockOwner` | session mode/local handoff/queue ack |
| terminal | core 真实 PTY | CLI terminal 经 Hub 转发 |
| Chat 渲染 | `ChatMessage.kind` + React 渲染 | message window store + chat blocks + assistant-ui |

## 技术路线如何影响显示

### 1. HAPI 可以显示 queued/pending 状态

因为 HAPI 在消息模型里显式保留 localId、queued、scheduledAt、invokedAt。Web 发送后，即使 CLI 还没消费，UI 也能显示“已排队”状态；CLI 消费后通过 `messages-consumed` ack 转为 sent。

evcod 当前没有同等字段。Web 消息一旦进入 core，就显示为 user message；是否被 agent 消费，要靠 session/turn 事件间接判断。

### 2. HAPI 多端刷新更容易恢复一致状态

HAPI 的 message window store 会持久化窗口和 queued 消息，还会在 SSE 事件中修正 invokedAt。刷新页面或多个客户端同时观看时，pending/visible/queued 状态更容易恢复。

evcod 的 Web 端主要依赖 REST messages + 最近 WebSocket events。它适合本地实时工作流，但对复杂多端消息窗口的设计不如 HAPI 深。

### 3. evcod terminal 更贴近本地真实终端

evcod 的 TerminalService 持有真实 PTY，TerminalView 直接显示 output frame。HAPI 的 terminal 是通过 CLI/Hub terminal namespace 转发，更适合远程控制和多端，但链路更长。

因此 evcod 的 terminal 体验更像“本机控制台嵌入 Web”；HAPI 更像“把 CLI session 暴露给远程 Web/手机”。

### 4. HAPI 的行为边界更偏远程协作

HAPI 的强项是：

- session alive。
- queued message。
- scheduled message。
- consumed ack。
- local/remote handoff。
- terminal namespace。

evcod 的强项是：

- Go core 同时掌握 Chat 和 PTY。
- Web prompt 可注入 native TUI。
- transcript mirror 可保留 CLI 原生体验。

两者不是谁完全替代谁，而是核心目标不同。

## evcod 可借鉴 HAPI 的能力

### 1. 引入 localId 和 invokedAt

当前 `ChatMessage` 可保留 server id，但 Web 发送时可以增加 client localId。agent/warp 真正消费 turn 时回写 invokedAt 或 consumedAt。

收益：

- Web 可区分“已发送到 core”和“已被 agent 接收”。
- 可以减少刷新或重连后的乐观消息重复。
- 可以让 terminal-origin/Web-origin 的 dedupe 更稳定。

### 2. 增加 queued message 状态

当 session lock 被 terminal 占用或 warp 未在线时，Web 输入不一定要立即变成普通 user message，可以显示 queued/pending。

收益：

- 用户知道消息不是没响应，而是在等待执行。
- composer 行为更可解释。
- 可以支持取消尚未消费的消息。

### 3. 设计 message window store

evcod 当前 Chat 如果历史很长，可以借鉴 HAPI 的 visible/pending window：

- 滚动到底部时自动追加。
- 用户滚动上方时，新 assistant 消息进入 pending indicator。
- queued user messages 不因 trim 丢失。

这能提升长会话和持续 agent 输出的可用性。

### 4. 强化 typed protocol

evcod 的 WebSocket event payload 比较开放。可以在 TypeScript 层定义事件 schema，类似 HAPI `shared/src/socket.ts`：

- `message.stream`
- `message.delta`
- `turn.requested`
- `turn.completed`
- `agent.session.locked`
- `terminal.output`

收益是前后端和 warp 的协议错误会更早暴露。

## 小结

HAPI 是“远程同步 Hub 路线”，核心不是把 Chat 和 terminal 都放在本地 core，而是让 CLI、Hub、Web 之间有可靠消息生命周期。它造成的显示差异是：HAPI 更容易展示 queued/pending/ack/多端窗口状态；evcod 更容易展示真实 terminal 和 native TUI。若 evcod 要增强多端可靠性，HAPI 的 localId/invokedAt/messages-consumed/message-window-store 是最值得复刻的部分。
