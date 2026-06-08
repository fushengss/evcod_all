# AionUi 技术路线对比

## AionUi 总体架构

AionUi 是 Electron/desktop 客户端路线。它通过桌面主进程、IPC bridge、HTTP/WS adapter 接入 `aioncore` 或 ACP 类后端，再把后端 stream 转换为前端可渲染的 `TMessage`。

核心路径：

- `参考项目/AionUi-2.1.9/packages/desktop/src/common/adapter/ipcBridge.ts`
- `参考项目/AionUi-2.1.9/packages/desktop/src/common/chat/chatLib.ts`
- `参考项目/AionUi-2.1.9/packages/desktop/src/renderer/pages/conversation/components/ChatConversation.tsx`
- `参考项目/AionUi-2.1.9/packages/desktop/src/renderer/pages/conversation/platforms/acp/useAcpMessage.ts`
- `参考项目/AionUi-2.1.9/packages/desktop/src/renderer/pages/conversation/platforms/aionrs/useAionrsMessage.ts`
- `参考项目/AionUi-2.1.9/packages/desktop/src/renderer/pages/conversation/Messages/hooks.ts`

与 evcod 的核心区别：

- evcod 的中心是本地 Go core + PTY + warp mirror。
- AionUi 的中心是结构化 conversation protocol + Electron IPC + typed UI message。

## ipcBridge 和 conversation stream

`ipcBridge.ts` 中的 conversation 接口把发送和流式响应统一成桌面端 API：

- `conversation.sendMessage`：向 `/api/conversations/{conversation_id}/messages` 发送消息。
- `conversation.responseStream`：监听 `message.stream`。
- `conversation.turnCompleted`、confirmation、artifacts 等也经 IPC/REST/WS 桥接。
- `acpConversation.sendMessage` 复用 conversation send。

这说明 AionUi 的前端不是直接面对 terminal transcript，而是面对后端明确发出的 response stream。

## ChatConversation 路由平台

`ChatConversation.tsx` 根据 conversation 类型选择不同平台：

- `AcpChat`
- `AionrsChat`
- OpenClaw
- Nanobot
- Remote

这是一种“平台化 Chat renderer”。不同后端协议有自己的 hook 和 send box，但最终都落到统一的 message list。

evcod 当前也有 agentType，但它主要影响 `evcod-warp <agent>` 的启动和 normalizer，而不是为每个平台建立完全独立的 Chat hook。

## TMessage 类型系统

`chatLib.ts` 中的 `TMessage` 类型比 evcod 的 `ChatMessage.kind` 更细：

- `text`
- `tips`
- `tool_call`
- `tool_group`
- `agent_status`
- `permission`
- `acp_permission`
- `acp_tool_call`
- `plan`
- `thinking`
- `available_commands`

`transformMessage(IResponseMessage)` 将后端 stream 事件转换为 `TMessage`，`composeMessage` 再负责把同一 `msg_id` 的流式片段合并。

这带来两个直接结果：

1. UI 能为每种消息类型提供独立组件。
2. 合并逻辑可以围绕 `msg_id/call_id/tool_call_id/permission_call_id` 精确更新，而不是简单 append。

## ACP 路线

`platforms/acp/AcpSendBox.tsx` 和 `useAcpMessage.ts` 的关键点：

- 发送消息后等待后端返回 `msg_id`。
- 用这个 `msg_id` 渲染 optimistic user bubble。
- `useAcpMessage` 监听 `ipcBridge.acpConversation.responseStream`。
- stream event 通过 `transformMessage` 转换。
- 使用 `addOrUpdateMessage` 合并。
- 跟踪 running、aiProcessing、acpStatus、token usage、slash commands、thinking。
- thinking 有 active/done/duration 生命周期。
- tool/permission/status/error/request trace 都有对应处理。

这与 evcod 的差异非常明显：

- evcod 的 optimistic user message 是 core 创建后广播，key 是 `ChatMessage.id/turnId/seq`。
- AionUi 倾向于先拿 server `msg_id`，再用同一 key 去重和合并。

因此 AionUi 对“用户气泡、DB 历史、stream 事件重复”处理更稳。

## aionrs 路线

`platforms/aionrs/AionrsSendBox.tsx` 和 `useAionrsMessage.ts` 的关键点：

- SendBox 要求选择 model。
- 如果 busy，会有命令排队语义。
- 发送后同样用 server `msg_id` 渲染 optimistic user bubble。
- `useAionrsMessage` 监听 `conversation.responseStream`。
- 维护 `streamRunning`、`hasActiveTools`、`waitingResponse`、`thought`、token usage。
- tool group 状态会驱动 waiting/processing UI。

这说明 AionUi 的“是否忙碌”不是单一 lockOwner，而是由 stream 状态、active tools、waiting response、thought 状态共同决定。

evcod 的 composer 状态更偏“session lock 谁拥有”；AionUi 的 composer 状态更偏“结构化 agent stream 正处于哪个阶段”。

## indexed merge

`Messages/hooks.ts` 是 AionUi 最值得借鉴的地方之一。它做了：

- `msgIdIndex: msg_id -> index`
- `callIdIndex`
- `toolCallIdIndex`
- `permissionCallIdIndex`
- `WeakMap` 缓存 message list index
- 批量 pending update，避免频繁 setState
- `composeMessageWithIndex` 用索引快速定位并合并
- text 同 `msg_id` 追加
- thinking 使用 `thinking:${msg_id}` 避免与 text 冲突
- plan/agent_status/tips 等按 `msg_id` 替换或更新
- tool_group 走特殊合并
- DB messages 和 streaming messages 同时存在时，优先保留更长的 streaming text，避免旧 DB snapshot 覆盖实时内容

evcod 当前 `ConversationView` 的合并更轻量，适合当前规模。但随着 tool/result/thinking/usage 类型增多，AionUi 这种 indexed merge 可以显著降低重复、闪烁、O(n) 扫描和 stale snapshot 覆盖风险。

## thinking UI

`MessageThinking.tsx` 展示了 AionUi 对 thinking 的完整组件化：

- active thinking 显示 elapsed timer。
- done thinking 显示 duration。
- 可以折叠或紧凑展示。
- 状态来自 message content/status。

evcod 当前可渲染 reasoning/thinking，但缺少 active thinking ref、done completion、duration 锁定等生命周期。

因此 AionUi 的 thinking 更像“可观察过程”；evcod 的 thinking 更像“消息内容分类”。

## tool group UI

`MessageToolGroup.tsx` 和相关 hooks 让 AionUi 能把多个工具步骤组织成一个过程组：

- 同一 call id 的更新合并到已有工具项。
- 工具状态驱动 running/completed/error。
- permission 与 tool call 可关联。
- UI 可以展示步骤、错误数量、当前执行工具。

evcod 当前 `tool_call/tool_result` 更轻。优点是通用，适配多 agent 简单；缺点是多个工具步骤之间的分组、状态、permission、重试展示不如 AionUi。

## 与 evcod 的关键对比

| 维度 | evcod | AionUi |
| --- | --- | --- |
| 应用形态 | Web UI + Go core + warp | Electron desktop + IPC adapter |
| 执行来源 | native CLI / transcript / opencode / backend | aioncore / ACP / structured backend |
| 终端地位 | 核心能力，真实 PTY | 非核心，Chat protocol 更重要 |
| 消息模型 | `ChatMessage.kind + payload` | `IResponseMessage -> TMessage` typed union |
| 合并 key | message id / turn id / status | `msg_id`、call id、permission id |
| thinking | reasoning/thinking kind | active/done/duration lifecycle |
| tool | tool_call/tool_result | tool_group、permission、call indexed merge |
| optimistic UI | core 创建 user message 后广播 | 等 server msg_id 后渲染 user bubble |
| stale DB 处理 | 较轻 | 流式文本优先于旧 DB compact snapshot |

## 技术路线如何影响显示

### 1. AionUi 的 Chat 更“组件化”

因为后端 stream 已经是结构化事件，前端可以直接按类型映射组件。tool、thinking、permission、plan 都有明确 UI。

evcod 的 Chat 信息来自 normalizer。若 transcript 没有给出结构，前端无法凭空渲染精细组件。

### 2. AionUi 更少重复和闪烁

server-assigned `msg_id` 贯穿发送、历史、stream 合并。indexed merge 又能按 call id 更新已有项。结果是同一条消息更容易稳定地“原地更新”。

evcod 当前也有 messageId delta，但跨 Web optimistic、terminal echo、transcript mirror、DB reload 的统一去重 key 还可以增强。

### 3. AionUi 的 busy 状态更细

AionUi 可区分：

- waiting response。
- stream running。
- active tools。
- active thinking。
- permission pending。

evcod 主要看 session lock 和 turn 状态。它更适合判断控制权，不如 AionUi 适合展示 agent 内部阶段。

### 4. evcod 的 terminal 更真实

AionUi 的强项是 structured Chat。evcod 的强项是 real PTY。真实 native TUI 的颜色、布局、交互状态，AionUi 的 Chat 组件路线不会天然具备。

## evcod 可借鉴 AionUi 的能力

### 1. 引入统一 msg_id 概念

可以保留现有 `ChatMessage.id`，但增加与 turn/stream 相关的 `msgId` 或 payload key，让：

- user optimistic message。
- assistant stream。
- DB reload。
- transcript mirror。

能围绕同一个 key 去重。

### 2. 前端 indexed merge

为 ConversationView 抽出类似 AionUi 的 message merge module：

- `msgIdIndex`
- `toolCallIdIndex`
- `turnIdIndex`
- `thinkingKey`
- batched update queue

这样可以承载更多过程消息，而不用在 React state 更新时反复线性扫描。

### 3. thinking lifecycle

把 `reasoning/thinking` 从普通块升级为：

- active。
- streaming。
- done。
- duration。
- collapsed/expanded。

这会明显改善过程渲染的质感。

### 4. tool_group

当前 `tool_call/tool_result` 可继续保留，但可增加 UI 聚合层：

- 同 turn 连续工具调用归为 group。
- 同 call id 的 call/result 合并。
- 显示步骤数、失败数、当前工具。

这不要求 core 立即改变消息模型，前端可先从已有 kind 和 payload 做派生。

## 小结

AionUi 是“结构化协议 + 强类型 UI 消息 + indexed merge”的路线。它带来的显示效果是：thinking 更完整、工具过程更清晰、权限和状态更细、流式合并更稳定。evcod 若要提升 Chat 质感，不应复制 Electron 形态，而应借鉴 AionUi 的 message taxonomy、`msg_id`、indexed merge、thinking lifecycle 和 tool_group UI。
