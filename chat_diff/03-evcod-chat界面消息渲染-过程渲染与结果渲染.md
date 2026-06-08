# evcod Chat 界面消息渲染、过程渲染与结果渲染

## 渲染入口

当前项目 Chat UI 的核心入口是 `evcod/webui/src/components/ConversationView.tsx`。它的职责包括：

- 加载 conversation messages。
- 订阅 WebSocket 事件并合并到本地 message state。
- 根据 session/terminal 状态控制输入框可用性。
- 渲染不同 `ChatMessage.kind`。
- 在需要时自动启动 agent terminal command。

终端 UI 的入口是 `evcod/webui/src/components/TerminalView.tsx`。它不渲染 Chat message，而是渲染 xterm 字节流。

## 数据进入 ConversationView 的方式

ConversationView 的消息来源有两类：

1. 初次加载：调用 REST 获取 `/api/conversations/{id}/messages`。
2. 实时更新：通过 App 级 WebSocket 事件接收 `message.stream`、`message.delta`、`message.status` 等。

事件处理的基本语义：

| 事件 | UI 行为 |
| --- | --- |
| `message.stream` | 插入一条完整消息或过程消息 |
| `message.delta` | 找到已有 messageId，追加 delta 到 content |
| `message.status` | 更新状态，例如 streaming -> done/error |
| `turn.completed` | 刷新运行状态，允许输入继续 |
| `agent.session.*` | 更新锁、pane 绑定、agent 状态 |

`evcod/webui/src/App.tsx` 负责建立 WebSocket、给事件加单调 `seq`、保留最近事件，并让页面组件按 conversation/pane 过滤消费。

## messageParts 解析

`evcod/webui/src/messageParts.ts` 是 Chat 渲染前的重要解析层。它把 `ChatMessage` 的 `kind/content/payload` 翻译成 UI 更容易消费的 parts。当前主要覆盖：

- assistant text：markdown 渲染。
- reasoning/thinking：作为思考过程块。
- tool_call：展示工具名、参数、文件编辑 diff 等。
- tool_result：展示工具执行结果。
- usage：展示 token / cost / model 等用量信息。
- plan：展示计划。
- error：展示错误。

这说明当前项目已经不只是“纯 markdown 聊天”。它具备过程渲染能力，只是过程粒度由 `evcod_warp` normalizer 能否提供结构决定。

## 结果渲染：assistant text

assistant 最终回答通常是 `kind = text` 或等价的 assistant 文本消息。Core 通过 `message.delta` 持续追加 content，前端按 messageId 合并。

显示效果：

- 用户看到一个不断增长的 assistant 气泡。
- 内容按 markdown 渲染。
- 如果流式结束，状态从 streaming 变为 done。

技术影响：

- 这种方式对普通回答体验足够好。
- 但如果 assistant 文本中夹杂 tool/progress JSON，前端不会自动拆分，除非 normalizer 已经拆成单独 kind。
- 与 AionUi 相比，当前项目不是用 `msg_id + type` 的 indexed merge，而是以 `ChatMessage.id` 为主做追加和更新。

## 过程渲染：thinking / reasoning

当前项目支持 `reasoning` / `thinking` 类消息。它们通常来自 agent 的中间事件或 transcript 中的思考段。

显示效果：

- 可以与最终回答分开。
- 可以呈现“正在思考”或“推理内容”。
- 状态依赖 message status，而不是独立 thinking lifecycle。

与 AionUi 的差异：

- AionUi 的 `thinking` 有明确状态、active ref、done、duration、elapsed timer；对应 `MessageThinking.tsx`。
- evcod 当前更像“把思考作为一种消息类型渲染”，还没有完整的 thinking 生命周期 UI。

因此 AionUi 的思考展示更像“过程组件”，evcod 的思考展示更像“结构化消息块”。

## 过程渲染：tool_call / tool_result

当前项目把工具调用和工具结果作为不同 kind：

- `tool_call`：工具名、参数、call id、可能的文件路径或 diff。
- `tool_result`：工具输出、成功/失败、摘要。

ConversationView 对文件编辑类工具会尝试从 tool args 中提取 diff 信息，形成更接近开发工具的展示。

显示效果：

- 用户可以看到 agent 做了什么工具调用。
- 如果 normalizer 提供了 call/result 关联信息，UI 可以把调用和结果组合或相邻展示。
- 如果只有纯文本日志，UI 只能展示文本，无法构建工具卡片。

与 HAPI 的差异：

- HAPI 的 Web Chat 使用 `normalizeDecryptedMessage`、`reduceChatBlocks`、`reconcileChatBlocks`、`buildVisibleChatBlocks` 把 agent messages 归约成 blocks，并与 queued/pending 状态结合。
- evcod 的过程渲染更依赖 `ChatMessage.kind`，没有 HAPI 那种窗口 store 与 queued user message 深度结合的模型。

与 AionUi 的差异：

- AionUi 有 `tool_group`，并通过 `call_id/tool_call_id/permission_call_id` 建索引，能把同一组工具步骤高效合并。
- evcod 当前是更轻的 `tool_call/tool_result` 模型，适合快速承载多 agent 输出，但复杂工具组 UI 表达不如 AionUi。

## 过程渲染：usage / plan / error

这些 kind 对 Chat 的“过程可解释性”很重要：

- `usage`：展示 token、模型、费用或耗时等信息。
- `plan`：展示 agent 的计划步骤。
- `error`：展示执行错误。

当前项目的优势是 `payload` 开放，新增 kind 成本较低。缺点是如果不同 agent 的 payload 格式不一致，前端需要做兼容，或者由 normalizer 统一字段。

## TerminalView 的渲染方式

TerminalView 与 ConversationView 完全不同：

- 它先读取 terminal snapshot。
- 再订阅 `terminalOutput`。
- 输出 frame 是 base64 编码的 terminal 字节流。
- xterm 负责解释 ANSI 控制序列、光标移动、颜色、全屏 TUI。
- 用户输入通过 xterm `onData` 发到 `/api/terminal/panes/{paneId}/input`。

所以 TerminalView 的“过程渲染”是 native TUI 自己的过程，而不是 React 组件拆分后的过程。

显示差异的直接原因：

| 内容 | TerminalView | ConversationView |
| --- | --- | --- |
| 颜色/布局 | 由 ANSI/TUI 控制 | 由 React/CSS 控制 |
| 临时状态 | 会显示，例如 spinner、选择框、光标状态 | 通常不显示，除非 transcript 记录 |
| 工具调用 | 可能是 CLI 原生文本/TUI | 可渲染为 tool block |
| 思考内容 | 取决于 CLI 是否在 terminal 打印 | 取决于 normalizer 是否生成 reasoning |
| 历史回放 | terminal snapshot + output seq | messages REST + WebSocket event |

## Composer 状态

ConversationView 会根据 agent session 状态控制输入框：

- 如果 terminal 正在控制 session，Web composer 可能被禁用。
- 如果 web 正在执行 turn，composer 可能进入等待或运行状态。
- cancel/release 会影响能否继续输入。

这与 HAPI/AionUi 的 busy/pending 差异明显：

- HAPI 使用 queued/pending/invokedAt 表达“消息还没被 CLI 消费”。
- AionUi 使用 streamRunning/aiProcessing/waitingResponse/hasActiveTools 表达“结构化 stream 当前状态”。
- evcod 使用 session lock owner 表达“谁拥有控制权”。

## 渲染质量由哪里决定

当前项目 Chat 渲染质量主要由四个点决定：

1. Core 是否给消息稳定的 `id/seq/turnId/status`。
2. Warp normalizer 是否能把 agent 输出拆成明确 kind。
3. ConversationView 是否能按 kind 做清晰 UI 分组。
4. WebSocket delta/status 事件是否按顺序到达并正确合并。

其中第 2 点是与 AionUi 最大的差距。AionUi 后端 stream 本身类型丰富，前端可直接映射为 `TMessage`；evcod 面对的是多种 CLI transcript，必须做协议适配。

## 典型显示差异解释

### 为什么 terminal 已经动了，但 Chat 还没出现？

因为 terminal 展示的是 PTY 输出；Chat 展示的是 transcript/protocol mirror。native CLI 可以先在屏幕上输出 spinner 或临时文本，稍后才把语义消息写入 transcript。

### 为什么 Chat 有工具卡片，但 terminal 只是文本？

因为 normalizer 从 transcript 或 JSONL 中识别出了 tool_call/tool_result，React 按结构化组件渲染；terminal 仍然显示 CLI 原生输出。

### 为什么 terminal 有漂亮 TUI，Chat 没有？

TUI 是字节流和 ANSI 控制序列，不适合直接转成 Chat 气泡。Chat 只保留语义层，忽略光标、布局、局部刷新等 terminal 细节。

### 为什么 AionUi 的 thinking 更精致？

AionUi 的 stream 事件中 thinking 是一等消息类型，并且前端有 active/done/duration 合并逻辑。evcod 当前只有 `reasoning/thinking` kind，没有完整生命周期组件。

## 小结

当前项目的 UI 渲染是“双视图双数据源”：

- TerminalView：真实 PTY 输出，忠实但不语义化。
- ConversationView：结构化 ChatMessage，语义化但依赖 normalizer。

因此它天然会出现“terminal 更真实、Chat 更摘要化”的显示差异。这不是单纯 UI 实现问题，而是技术路线决定的结果。
