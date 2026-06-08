# evcod Chat 到终端与终端到 Chat 双向同步

## 总览

当前项目的双向同步不是简单的“Chat 文本等于 terminal 文本”。它由三条路径叠加而成：

1. Web Chat 输入触发 core 的 `turn.requested`，`evcod_warp` 接收后驱动 agent。
2. Terminal 里的真实输入输出由 Go core PTY 和 xterm 直接同步，形成“真实终端镜像”。
3. `evcod_warp` 从 native agent transcript、JSONL、ACP/Codex/opencode 事件中解析语义消息，再回写 Chat。

所以当前项目同时存在两个视图：

- TerminalView：展示真实字节流和 ANSI/TUI 状态。
- ConversationView：展示结构化 ChatMessage。

两者关联，但不是同一个数据源。

## 关键组件

| 组件 | 路径 | 同步职责 |
| --- | --- | --- |
| Core ChatService | `evcod/core/internal/services/services.go` | 保存 user/agent 消息，发布 `message.*` 和 `turn.*` |
| Core TerminalService | `evcod/core/internal/services/services.go` | 创建 PTY、接收输入、广播 terminal output |
| Web API | `evcod/webui/src/api.ts` | 发送 Chat、terminal input、resize、agent command |
| TerminalView | `evcod/webui/src/components/TerminalView.tsx` | xterm 初始化、snapshot、输出写入、输入转发 |
| ConversationView | `evcod/webui/src/components/ConversationView.tsx` | Chat 消息加载、事件合并、composer 状态 |
| CoreBridge | `evcod_warp/src/core-bridge.js` | warp 调用 core REST/WS |
| SessionController | `evcod_warp/src/session-controller.js` | 订阅 `turn.requested`，执行 backend，回写 stream |
| NativeAgent | `evcod_warp/src/native-agent.js` | 启动 native TUI，poll transcript，terminal/web 双向注入 |
| Normalizer | `evcod_warp/src/normalizer.js` | 不同 agent 输出 -> 统一 Chat kind |
| Opencode route | `evcod_warp/src/opencode-tui.js`、`opencode-server.js` | opencode server/session/TUI 的特殊同步 |

## Web Chat -> Agent -> Chat

这是用户在 Web Chat 输入框发送消息时的主路径。

```text
用户在 ConversationView 输入
  -> api.sendMessage(conversationId, content)
  -> POST /api/conversations/{id}/messages
  -> ChatService.Send()
       1. 保存 user ChatMessage
       2. Publish message.stream
       3. Publish turn.requested
  -> Web UI 立即显示 user message
  -> evcod_warp 通过 /ws/relay 收到 turn.requested
  -> SessionController 加锁并调用 backend
  -> backend 流式返回 text/reasoning/tool/usage/plan/error
  -> CoreBridge addAgentMessage / appendDelta / updateStatus
  -> Core Publish message.stream / message.delta / message.status
  -> ConversationView 合并并渲染 assistant 侧消息
  -> CompleteTurn 发布 turn.completed
```

### 这个路径的行为特点

- 用户消息显示很快，因为 core 在执行前就保存并广播 user message。
- agent 执行是否开始，取决于 warp 是否在线、session 是否绑定、lock 是否可获得。
- assistant 文本通常走 `message.delta`，避免每个 token 都成为一条消息。
- 非文本过程消息通常作为独立 `ChatMessage.kind` 插入，例如 `reasoning`、`tool_call`、`tool_result`、`usage`。

### 与 HAPI 的区别

HAPI 的 Web message 有 localId、queued、scheduledAt、invokedAt、messages-consumed ack 等生命周期；evcod 当前只是保存 user message 并发布 `turn.requested`。这让 evcod 路径更短，但对“已排队但还未被 CLI 消费”“多端刷新后保留 pending 状态”的表达较弱。

### 与 AionUi 的区别

AionUi 的发送通常等待后端返回 server-assigned `msg_id`，再用同一个 `msg_id` 渲染 optimistic user bubble。evcod 当前 user message 由 core 直接生成 `id/turnId/seq`，assistant 消息由 warp 回写。这更适合 Web/core/warp 分层，但 UI merge 的 key 不如 AionUi 的 `msg_id` 统一。

## Web Chat -> Terminal 注入

对 native TUI 类 agent，Web 输入不一定直接调用 agent SDK。`evcod_warp/src/native-agent.js` 会把 Web prompt 注入到真实 terminal pane：

```text
ConversationView 发送 Web prompt
  -> core 发布 turn.requested
  -> native-agent 收到 turn.requested
  -> 判断该 turn 来自 web
  -> lock owner = web
  -> CoreBridge.inputPane(paneId, terminalSubmit(prompt))
  -> Go core 写入 PTY stdin
  -> native CLI 在真实 TUI 中收到同样的输入
  -> terminalOutput 广播给 TerminalView
  -> native-agent poll transcript
  -> normalizer 把 transcript 转成 ChatMessage
```

这条路径解释了当前项目的一个重要现象：Web Chat 发送的 prompt 会“真的进入终端”，因此 terminal 中可以看到 native CLI 的原生处理过程；Chat 侧看到的是 transcript 解析后的结构化结果。

### 技术收益

- 保留 native TUI 的快捷键、渲染、上下文状态和 agent 原生行为。
- 用户可以在 Web Chat 和 terminal 之间切换，不必放弃 terminal。
- 不需要为每个 agent 重写完整协议，只要能启动 CLI 并读取 transcript。

### 技术代价

- terminal 注入依赖 CLI 当前状态。如果 TUI 正处于确认框、编辑器、选择框，直接注入 prompt 可能与用户预期不同。
- Chat 侧不能天然知道 terminal 屏幕上的所有 UI 状态，只能知道 transcript 或协议事件记录下来的语义内容。
- 去重需要处理 Web echo 与 terminal-origin prompt 的重叠，否则同一条用户消息可能在 Chat 中重复出现。

## Terminal -> Chat

用户也可以直接在 terminal 中使用 native TUI。此时 Chat 侧靠 transcript mirror 感知 terminal-origin turn：

```text
用户在 TerminalView/xterm 中输入
  -> TerminalView onData
  -> POST /api/terminal/panes/{paneId}/input
  -> Go core 写入 PTY
  -> native CLI 处理并写 transcript/JSONL
  -> native-agent poll transcript
  -> 检测新 user/assistant/tool/reasoning 记录
  -> dedupe 已由 Web 发送过的 echo
  -> CoreBridge.addAgentMessage 或 appendDelta
  -> core 发布 message.stream/message.delta
  -> ConversationView 显示 terminal-origin 内容
```

这里的“terminal -> Chat”不是从 terminal 字节流直接解析，而是从 agent transcript 解析。这一点非常关键：terminal 字节流包含光标移动、ANSI 控制码、TUI 布局、临时状态；transcript 才是相对稳定的语义记录。

### lockOwner 的作用

`AgentSession.lockOwner` 用于避免 Web 和 terminal 同时驱动同一个 agent：

- Web 发起 turn 时，warp 锁定 session，owner 通常为 `web`。
- Terminal origin 被检测到时，owner 可以变为 `terminal`。
- ConversationView 会根据 session 状态禁用 composer 或提示当前被 terminal 占用。
- turn 完成后 release lock，允许另一侧继续。

这和 HAPI 的 `messages-consumed` 不同。HAPI 是“消息队列被 CLI 消费”的 ack；evcod 是“当前 agent 控制权”的互斥锁。

## opencode 特殊路径

opencode 不完全走普通 native transcript 模式。`evcod_warp/src/opencode-tui.js` 与 `opencode-server.js` 的路线更接近“server session + TUI attach”：

```text
spawn opencode serve
  -> 创建 opencode HTTP session
  -> attach native TUI
  -> Web prompt 通过 opencode HTTP session 发送
  -> 同时保持 terminal TUI
  -> poll opencode session messages
  -> mirror parts 到 evcod Chat
```

这个路径说明当前项目不是只有一种 adapter。它的 core 抽象是统一的：无论 backend 是 native transcript、流式 JSON、还是 opencode server，最后都要回写 core 的 `ChatMessage` 和 `message.*` 事件。

## 消息 normalizer

`evcod_warp/src/normalizer.js` 是 Chat 结构化程度的决定点。它把不同来源规范化为统一 kind：

- `text`
- `reasoning` / `thinking`
- `tool_call`
- `tool_result`
- `usage`
- `plan`
- `error`

如果某个 agent transcript 提供了 tool call ID、参数、结果、token usage，Chat 就能展示较完整过程；如果 transcript 只提供纯文本，Chat 就只能展示文本。

这正是当前项目与 AionUi 的根本差异之一：AionUi 的 backend stream 已经是结构化事件，normalizer 压力小；evcod 需要从多种 native CLI 记录中补齐结构。

## TerminalView 同步细节

`evcod/webui/src/components/TerminalView.tsx` 主要做四件事：

1. 初始化 xterm。
2. 先拉取 `/snapshot`，恢复历史输出。
3. 订阅 `terminalOutput` 事件，把 base64 frame 解码后写入 xterm。
4. 将 xterm `onData` 和 resize 通过 REST 发回 core。

它还会用事件 `seq` 跳过旧 output，避免 snapshot 后重复写入历史帧。

这导致 TerminalView 的显示最接近真实 terminal：它不是 markdown，不会把 tool call 渲染成卡片，也不会隐藏 TUI 中的临时状态。它显示的是 terminal 实际输出。

## ConversationView 同步细节

`evcod/webui/src/components/ConversationView.tsx` 订阅以下事件并更新 message list：

- `message.stream`：插入新消息。
- `message.delta`：按 messageId 追加内容。
- `message.status`：更新状态。
- agent session event：刷新锁和状态。
- turn event：刷新当前 turn 完成状态。

它还负责根据 session/pane/mode 自动启动 agent terminal command。`evcod/webui/src/api.ts` 中的 `agentCommand()` 会构造类似：

```text
evcod-warp <agent> --core ... --conversation ... --terminal --pane ...
```

这表示当前项目把 agent bridge 当成一个可以在 terminal 中启动的命令，而不是纯后端服务。这样可以保留 native CLI 的现场感，也让 terminal 成为 bridge 的可见载体。

## 同步失败和显示差异的来源

| 场景 | 可能表现 | 根因 |
| --- | --- | --- |
| warp 未连接 | Web user message 已显示，但 assistant 不响应 | `turn.requested` 没有执行端消费 |
| terminal 正在交互确认 | Web prompt 注入后未按预期执行 | terminal 当前不是普通 prompt 输入状态 |
| transcript 延迟写入 | Terminal 已有输出，Chat 稍后才出现 | Chat mirror 依赖 transcript polling |
| normalizer 信息不足 | Chat 只有文本，没有工具卡片 | agent transcript 没有暴露结构化 tool 数据 |
| Web echo 与 terminal user 重叠 | 可能出现重复 user 消息 | Web-origin prompt 注入 terminal 后 transcript 又记录 user 输入，需要 dedupe |
| lock 未释放 | Chat composer 被禁用或新 turn 被阻塞 | session lock 仍认为上一 turn 进行中 |

## 小结

当前项目的双向同步路线可以概括为：

- Terminal 同步是真实 PTY 字节流同步。
- Chat 同步是 core `ChatMessage` 事件同步。
- Web prompt 可以被注入 terminal，terminal-origin 语义通过 transcript mirror 回到 Chat。
- lock/turnId/dedupe 是保证双向同步不混乱的关键。

这种路线最大的价值是保留 native terminal；最大的复杂度是 Chat 结构化渲染依赖 agent 输出解析，而不是一个统一强类型协议。
