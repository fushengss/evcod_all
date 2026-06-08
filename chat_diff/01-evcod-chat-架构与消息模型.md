# evcod Chat 架构与消息模型

## 一句话架构

当前项目把 Chat、Terminal 和 Agent Session 都收敛到 Go core：前端通过 REST 读写会话和消息，通过 WebSocket 接收统一事件；终端由 Go core 创建真实 PTY；`evcod_warp` 作为 agent 桥接层，把不同 CLI 或协议产生的输出写回 core 的 Chat 消息流。

可以把当前项目拆成四层：

| 层 | 代码路径 | 职责 |
| --- | --- | --- |
| Domain | `evcod/core/internal/domain/models.go` | 定义 `Conversation`、`ChatMessage`、`AgentSession`、`TerminalPane` 等核心实体 |
| Core API | `evcod/core/internal/api/router.go` | 暴露 REST 和 WebSocket，接收 Chat/agent/terminal 请求 |
| Core Service | `evcod/core/internal/services/services.go` | 管理消息落库、事件发布、PTY、agent session 锁 |
| Web/Warp | `evcod/webui/src/*`、`evcod_warp/src/*` | 前端渲染和输入；warp 订阅 turn、执行 agent、回写消息 |

## 核心实体

### ChatMessage

`evcod/core/internal/domain/models.go` 中的 `ChatMessage` 是当前项目 Chat 的最小结构化单元：

- `id`：消息 ID。
- `conversationId`：所属会话。
- `role`：通常是 `user`、`assistant`、`system` 等。
- `kind`：消息类型，如 `text`、`reasoning`、`tool_call`、`tool_result`、`usage`、`plan`、`error`。
- `content`：主要文本内容。
- `createdAt`：创建时间。
- `seq`：会话内递增序号，用于排序。
- `turnId`：归属的用户轮次。
- `source`：来源，如 Web 或 terminal。
- `status`：流式状态，如 streaming/done/error。
- `payload`：扩展数据，用于 tool 参数、usage、plan、error 等。

这个模型的特点是“轻量但开放”：`kind` 和 `payload` 足以承载结构化消息，但没有像 AionUi 那样把每种 UI 消息细分为强类型 TypeScript union，也没有像 HAPI 那样内建 queued/localId/invokedAt/scheduledAt 的 Web 消息生命周期字段。

### AgentSession

`AgentSession` 保存 Chat 与 terminal/agent 执行状态之间的关系：

- `conversationId`：绑定到哪个 Chat。
- `paneId`：绑定到哪个终端 pane。
- `agentType`：使用哪个 agent。
- `status`：运行状态。
- `lockOwner`：当前控制权归属，典型值是 `web` 或 `terminal`。
- `lockVersion`：锁版本，用于避免旧请求覆盖新状态。
- `turnId`：当前执行中的 turn。

这个实体决定了当前项目的双向同步方式：不是每条消息都由后端队列调度，而是以 session lock 表示“当前谁在驱动 agent”。Web 输入、terminal 输入、native TUI 输出都需要围绕这个锁来避免并发 turn 互相覆盖。

## REST 接口

`evcod/core/internal/api/router.go` 暴露三组关键接口。

### Conversation / Chat

- `GET /api/conversations`
- `POST /api/conversations`
- `GET /api/conversations/{id}/messages`

这些接口用于前端加载会话列表、创建会话、加载历史消息。

### Web 用户消息

- `POST /api/conversations/{id}/messages`

前端 Chat 输入框发送用户文本时调用此接口。Core 里 `ChatService.Send` 会创建一条 user message，然后发布两个事件：

- `message.stream`：告诉前端有一条新消息进入 Chat。
- `turn.requested`：告诉 warp 或其他 agent bridge，有一个新 turn 需要执行。

这个设计把“用户消息已显示”和“agent 开始处理请求”拆成两个事件。前者用于 UI 立即更新，后者用于执行端订阅。

### Agent 回写消息

- `POST /api/conversations/{id}/agent/messages`
- `PATCH /api/conversations/{id}/agent/messages/{messageId}`
- `PUT /api/conversations/{id}/agent/messages/{messageId}`
- `POST /api/conversations/{id}/turns/{turnId}/complete`

`evcod_warp` 通过这些接口向 core 写入 assistant 侧消息：

- `AddAgentMessage`：新增一条 assistant/tool/reasoning/usage 等消息，并发布 `message.stream`。
- `AppendMessageDelta`：向已有消息追加 delta，并发布 `message.delta`。
- `UpdateMessageStatus`：更新消息状态和 payload。
- `CompleteTurn`：发布 `turn.completed`。

这种接口形状说明当前项目支持“同一条 assistant 文本消息持续追加”的流式模型，也支持“tool_call/tool_result/usage/plan/error 作为独立消息插入”的过程模型。

### Agent Session

- `/api/agent/sessions`
- `/api/agent/sessions/{id}/lock`
- `/api/agent/sessions/{id}/release`
- `/api/agent/sessions/{id}/cancel`

session lock 是当前项目区别于 HAPI/AionUi 的关键。HAPI 更强调 queued message 和 CLI ack；AionUi 更强调一个 conversation stream 的 running 状态；当前项目则用 `lockOwner` 把 Web 和 terminal 的控制权显式互斥。

### Terminal

- `/api/terminal/panes`
- `/api/terminal/panes/{id}/snapshot`
- `/api/terminal/panes/{id}/input`
- `/api/terminal/panes/{id}/resize`

`TerminalService` 在 `evcod/core/internal/services/services.go` 中使用 `github.com/aymanbagabas/go-pty` 创建真实 PTY/ConPTY。终端输出写入 pane buffer，并通过 `terminalOutput` 事件广播。payload 中的 terminal frame 使用 base64 编码，前端再解码写入 xterm。

## WebSocket 事件

当前项目有两个 WebSocket 入口：

- `/ws/rpc`：Web UI 订阅事件，前端 `App.tsx` 保存最近事件并分发给各组件。
- `/ws/relay`：warp 订阅 core 事件，也可作为执行端桥接通道。

主要事件包括：

| 事件 | 来源 | 消费方 | 用途 |
| --- | --- | --- | --- |
| `message.stream` | ChatService / AgentService | Web Chat | 新消息插入列表 |
| `message.delta` | ChatService | Web Chat | 对已有消息追加流式文本 |
| `message.status` | ChatService | Web Chat | 改变消息状态 |
| `turn.requested` | ChatService.Send | warp | 触发 agent 执行 |
| `turn.completed` | ChatService.CompleteTurn | Web / warp | 标记 turn 结束 |
| `terminalOutput` | TerminalService | TerminalView | xterm 输出 |
| `agent.session.*` | AgentService | Web / warp | session 绑定、锁、释放、取消 |

## 当前项目的架构特点

### 1. Chat 与 Terminal 都在同一个 core 下

这使前端可以同时展示 Chat 和真实 terminal，而且 terminal 输入输出不依赖 agent 的结构化协议。只要能启动一个 CLI，就能在 xterm 里看到它的原生界面。

代价是：Chat 侧若想展示工具调用、思考、usage，就必须依赖 `evcod_warp/src/normalizer.js` 从 CLI transcript、JSONL 或协议事件中提取结构。不同 agent 输出格式不同，Chat 信息完整度天然不一致。

### 2. 用户消息与执行请求分离

`POST /messages` 先落 user message，再发 `turn.requested`。这使 UI 可以立即显示用户文本，同时让 warp 异步执行。

代价是：如果 warp 没有在线、session 没有正确绑定、terminal lock 被占用，用户消息可能已经出现在 Chat 中，但执行请求可能延迟或失败。当前项目用 session status/lock 和 turn completion 来修补这个时序。

### 3. 流式文本与结构化事件并存

assistant 文本可以通过 `message.delta` 追加；tool/reasoning/usage/plan/error 可以作为独立 `kind` 消息插入。

这是一种折中模型：比纯文本 transcript 强，但没有 AionUi 的 `TMessage` 那么细粒度，也没有 HAPI 的 message queue 生命周期字段。

### 4. Terminal 是字节流，不是 Chat 消息

`terminalOutput` 是 base64 frame，前端只负责写入 xterm。它不会天然变成 Chat 消息。Chat 消息来自 core 的 ChatService 或 warp 的 transcript/protocol mirror。

因此，用户在 terminal 看到的东西和 Chat 气泡看到的东西可能不同步到同一精度：terminal 是原生 TUI 全量输出，Chat 是解析后的语义摘要。

## 与参考项目的定位差异

| 维度 | evcod | HAPI | AionUi |
| --- | --- | --- | --- |
| 执行中心 | 本地 Go core + warp | CLI agent + Hub | Electron + aioncore/ACP |
| 终端 | core 持有真实 PTY | CLI/Hub 远程终端通道 | 非核心路线，主要是结构化 Chat |
| Chat 数据源 | REST 写入 + warp mirror | Hub DB + SSE + CLI socket | backend stream -> IPC/WS |
| 多端状态 | WebSocket 事件 + session lock | queued/localId/invokedAt + SSE store | msg_id + indexed merge |
| UI 信息完整度 | 取决于 normalizer | 取决于 CLI agent message schema | 结构化协议最完整 |

当前项目的技术路线适合“保留 native terminal 体验，同时补一个 Chat 视图”；HAPI 更适合“多端远程控制与可靠消息队列”；AionUi 更适合“桌面客户端内的高保真结构化 agent UI”。
