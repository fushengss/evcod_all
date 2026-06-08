# Chat 对齐文档

## 1. 结论

本项目的 Chat 部分可以对齐 `参考项目/paseo` 的交互界面和消息解析逻辑，但不建议把 `paseo` 的 agent/session/terminal 整套架构直接搬入。可行路线是：保留 evcod 当前的 Go core、真实 PTY、`evcod_warp` transcript mirror、pane 级 Chat/Terminal 模式切换和双边同步机制；在此基础上新增一层 `ChatMessage -> paseo-like StreamItem` 的前端适配模型，并增强 `evcod_warp/src/normalizer.js`，让回写到 core 的 payload 更接近 `paseo` 的 `AgentTimelineItem` / `ToolCallDetail`。

核心判断：

- 可行性：高。evcod 已有 `ChatMessage.kind/payload/status/turnId/source/seq`，足以承载 `paseo` 的大部分 timeline 信息。
- 主要工作量：中到高。UI 不是单个组件替换，而是消息归约、工具详情、Markdown、file link、diff 展示和滚动策略的整体升级。
- 主要风险：破坏 evcod 原有的 terminal/chat 同步、Web prompt 注入 terminal、terminal-origin prompt mirror 回 Chat、Web echo 去重、session lock 互斥。
- 推荐策略：分阶段迁移，先做解析与渲染适配层，再替换可视组件，最后优化滚动/虚拟列表/权限卡片等高级体验。

## 2. 已阅读范围

本项目核心代码：

- `evcod/webui/src/components/ConversationView.tsx`
- `evcod/webui/src/messageParts.ts`
- `evcod/webui/src/components/TerminalView.tsx`
- `evcod/webui/src/App.tsx`
- `evcod/webui/src/store.ts`
- `evcod/webui/src/components/PaneTabs.tsx`
- `evcod/webui/src/types.ts`
- `evcod/core/internal/domain/models.go`
- `evcod/core/internal/services/services.go`
- `evcod/core/internal/api/router.go`
- `evcod_warp/src/normalizer.js`
- `evcod_warp/src/native-agent.js`
- `evcod_warp/src/session-controller.js`
- `evcod_warp/src/core-bridge.js`
- `evcod/core/internal/services/agent_chat_test.go`
- `evcod_warp/test/normalizer.test.js`
- `evcod_warp/test/native-agent.test.js`

现有分析文档：

- `chat_diff/01-evcod-chat-架构与消息模型.md`
- `chat_diff/02-evcod-Chat到终端与终端到Chat双向同步.md`
- `chat_diff/03-evcod-chat界面消息渲染-过程渲染与结果渲染.md`

`paseo` 参考代码：

- `参考项目/paseo/packages/app/src/types/stream.ts`
- `参考项目/paseo/packages/app/src/agent-stream/model.ts`
- `参考项目/paseo/packages/app/src/agent-stream/layout.ts`
- `参考项目/paseo/packages/app/src/agent-stream/spacing.ts`
- `参考项目/paseo/packages/app/src/agent-stream/view.tsx`
- `参考项目/paseo/packages/app/src/components/message.tsx`
- `参考项目/paseo/packages/app/src/components/tool-call-details.tsx`
- `参考项目/paseo/packages/app/src/tool-calls/presentation.ts`
- `参考项目/paseo/packages/app/src/utils/tool-call-parsers.ts`
- `参考项目/paseo/packages/app/src/assistant-file-links/parse.ts`
- `参考项目/paseo/packages/protocol/src/agent-types.ts`
- `参考项目/paseo/packages/server/src/server/agent/timeline-projection.ts`
- `参考项目/paseo/packages/server/src/server/agent/providers/*/tool-call-*.ts`

## 3. evcod 当前 Chat 能力

evcod 当前不是纯 Chat 应用，而是 “真实 terminal + 结构化 Chat mirror” 的双视图系统。

当前数据模型：

- `ChatMessage` 有 `id/conversationId/role/kind/content/createdAt/seq/turnId/source/status/payload`。
- `AgentSession` 有 `conversationId/paneId/agentType/status/lockOwner/lockVersion/turnId`。
- `TerminalPane` 由 Go core 持有真实 PTY，前端 `TerminalView` 只负责 xterm 渲染。

当前同步路径：

- Web Chat 输入：`ConversationView -> POST /messages -> ChatService.Send -> message.stream + turn.requested -> evcod_warp -> agent -> agent messages/delta -> ConversationView`。
- Web Chat 到 terminal：native agent 模式下，`evcod_warp/src/native-agent.js` 会把 Web prompt 注入真实 pane PTY。
- Terminal 到 Chat：用户直接在 terminal TUI 输入时，warp 从 Claude/Codex/Gemini/Qwen transcript 中解析 user/assistant/tool/usage，再回写 core。
- 双边保护：`lockOwner` 区分 `web` / `terminal` 控制权，`pendingWebEchoes` 去重 Web 注入后 transcript 反写的用户消息。

当前 UI 特点：

- `ConversationView` 已支持 `text/reasoning/tool_call/tool_result/usage/plan/error`。
- `messageParts.ts` 已有轻量解析：thinking、tool、usage。
- `groupMessages()` 已能把 `tool_call` 和 `tool_result` 按 tool id 配对。
- `PaneTabs` 和 `store.ts` 已支持每个 pane 独立记忆 terminal/chat 模式和绑定的 conversationId。

## 4. paseo 可借鉴点

### 4.1 消息模型

`paseo` 的前端用 `StreamItem` 作为 UI timeline 模型：

- `user_message`
- `assistant_message`
- `thought`
- `tool_call`
- `todo_list`
- `activity_log`
- `compaction`

`paseo` 的协议层用 `AgentTimelineItem` 和 `ToolCallDetail` 统一 provider 输出。`ToolCallDetail` 覆盖：

- `shell`
- `read`
- `edit`
- `write`
- `search`
- `fetch`
- `worktree_setup`
- `sub_agent`
- `plain_text`
- `plan`
- `unknown`

这比 evcod 当前 `payload.toolName/input/output/error` 更强，适合作为后续 normalizer 的目标结构。

### 4.2 流式归约

`paseo/packages/app/src/types/stream.ts` 的关键机制：

- `reduceStreamUpdate()` 把 timeline event 归约成 `StreamItem[]`。
- `applyStreamEvent()` 使用 `tail/head` 模型：已完成历史进 tail，正在流式更新的 assistant/thought 留在 head。
- 工具调用按 `callId` 合并 running/completed/failed/canceled 生命周期。
- assistant chunk 和 reasoning chunk 会按连续 seq 或 messageId 合并。
- assistant markdown 会按 block 拆分，把已完成 block 提前固化，只让最后一个 block 跟随流式刷新。

这能显著减少当前 evcod 中 “整条 assistant message 反复重渲染” 和 “tool_call/tool_result 只做粗配对” 的问题。

### 4.3 渲染策略

`paseo` 的 `AgentStreamView` 不直接 map 原始消息，而是先构造 render model 和 layout：

- `buildAgentStreamRenderModel()` 分出 `historyVirtualized/historyMounted/liveHead`。
- `layoutStream()` 计算 user message 分组、tool sequence、assistant block 紧凑间距、turn footer。
- `ToolCall` 用 `ExpandableBadge` 展示工具摘要，桌面内联展开详情，移动端进入详情 sheet。
- `AssistantMessage` 使用 Markdown block 拆分、代码高亮、inline file link、图片解析。
- `AssistantTurnFooter` 提供时间、复制、turn duration。

evcod 可以借鉴这些交互，但需要改成普通 React DOM/CSS 实现，不应引入 `react-native-unistyles` 或完整 React Native 组件体系。

## 5. 不可破坏约束

以下能力必须保留，并作为验收标准：

1. terminal/chat 可随时切换。
   - 每个 pane 的模式独立保存。
   - 切换到 Chat 不销毁或重启 terminal PTY。
   - 切回 terminal 后仍显示原生 TUI 状态。

2. Chat 与 terminal 双边同步。
   - Web Chat prompt 仍能注入 native terminal。
   - Terminal-origin prompt 仍能通过 transcript mirror 回到 Chat。
   - Web echo 不能在 Chat 中重复生成 user message。

3. session lock 语义不变。
   - Web turn 和 terminal turn 仍通过 `lockOwner` 互斥。
   - terminal 控制 session 时，Chat composer 仍要进入受限状态。
   - cancel/release/complete turn 流程不变。

4. core 协议尽量保持兼容。
   - 保留现有 `ChatMessage` schema。
   - 不强制把 Go core 改造成 `paseo` daemon。
   - 新增字段优先放入 `payload`，必要时再扩展 domain。

5. 多 agent transcript mirror 不回退。
   - Claude/Codex/Gemini/Qwen 当前解析能力要保留。
   - opencode 特殊 server/session/TUI 路径要保留。

## 6. 建议目标架构

建议迁移后的 Chat 分四层：

1. Core storage/event 层：继续使用 `ChatMessage`、`message.stream`、`message.delta`、`message.status`、`turn.completed`。

2. Warp normalization 层：把不同 agent 的原始 transcript/protocol 解析为更接近 `paseo` 的 payload：
   - `payload.timelineType`
   - `payload.toolCallId`
   - `payload.toolName`
   - `payload.toolDetail`
   - `payload.metadata`
   - `payload.usage`
   - `payload.attachments`

3. Frontend adapter 层：新增 `chatStreamAdapter.ts`，把 evcod `ChatMessage[]` 和实时事件转换为 `EvcodStreamItem[]`。
   - 不直接在 `ConversationView` 内写复杂 switch。
   - 统一处理 assistant 合并、thinking 生命周期、tool lifecycle、todo/activity/compaction。

4. UI render 层：新增 paseo-like 组件组。
   - `ChatStreamView`
   - `UserMessageBubble`
   - `AssistantMessageBlock`
   - `ThoughtBadge`
   - `ToolCallBadge`
   - `ToolCallDetails`
   - `TodoListCard`
   - `ActivityLog`
   - `TurnFooter`
   - `ChatComposer`

## 7. 数据映射方案

| evcod ChatMessage | paseo-like StreamItem | 备注 |
| --- | --- | --- |
| `role=user kind=text` | `user_message` | 保留 `source`，区分 web/terminal |
| `role=assistant kind=text` | `assistant_message` | 按 `message.id` 或 `turnId` 作为 messageId |
| `kind=reasoning/thinking/thought` | `thought` | streaming -> loading，completed -> ready |
| `kind=tool_call/tool_result` | `tool_call` | 通过 `toolCallId` 合并生命周期 |
| `kind=usage` | turn footer 或 activity metadata | 不建议单独占一大块 |
| `kind=plan` | `tool_call` detail type `plan` 或 Activity/PlanCard | 参考 paseo 的 PlanCard |
| `kind=error` | `activity_log(error)` | 也可保留错误卡片样式 |

工具 payload 建议对齐：

```ts
type EvcodToolDetail =
  | { type: 'shell'; command: string; cwd?: string; output?: string; exitCode?: number | null }
  | { type: 'read'; filePath: string; content?: string; offset?: number; limit?: number }
  | { type: 'edit'; filePath: string; oldString?: string; newString?: string; unifiedDiff?: string }
  | { type: 'write'; filePath: string; content?: string }
  | { type: 'search'; query: string; content?: string; filePaths?: string[]; numMatches?: number }
  | { type: 'fetch'; url: string; result?: string; code?: number }
  | { type: 'plan'; text: string }
  | { type: 'unknown'; input: unknown; output: unknown };
```

## 8. 执行步骤

### 阶段 0：基线与保护

目标：冻结当前关键能力，避免迁移时误伤。

步骤：

1. 补充或确认测试覆盖：
   - Web Chat 发送后 terminal 注入。
   - terminal-origin 输入 mirror 到 Chat。
   - Web echo 去重。
   - pane A Chat 不污染 pane B Chat。
   - terminal/chat 切换后 terminal snapshot 和 xterm 状态仍正常。

2. 在文档和测试中明确不可破坏约束：
   - `store.ts` 的 `paneViews` 不能被全局 conversation state 替代。
   - `NativeAgentController` 的 `pendingWebEchoes` 不能删除。
   - `AgentSession.lockOwner` 不能改成单一 running boolean。

### 阶段 1：引入 paseo-like 类型和适配层

目标：先不大改 UI，只把消息归约从 `ConversationView` 中抽离。

建议新增：

- `evcod/webui/src/chat/streamTypes.ts`
- `evcod/webui/src/chat/chatStreamAdapter.ts`
- `evcod/webui/src/chat/toolDetail.ts`
- `evcod/webui/src/chat/chatStreamAdapter.test.ts`

具体工作：

1. 定义 `EvcodStreamItem`，参考 `paseo` 的 `StreamItem`，但不要依赖 `@getpaseo/protocol`。
2. 实现 `chatMessagesToStreamItems(messages)`。
3. 实现 tool lifecycle 合并：
   - `tool_call` 建立 running 项。
   - `tool_result` 找到相同 `toolCallId` 后合并为 completed/failed。
   - 没有 call 的 result 仍可显示为 unknown tool。
4. 实现 thought 合并：
   - 连续 reasoning chunk 合并。
   - status 从 streaming/completed 映射为 loading/ready。
5. 实现 assistant message block 拆分。
   - 可参考 `paseo/packages/app/src/utils/split-markdown-blocks.ts`。
   - 先支持 fence code block 安全拆分，避免流式过程中破坏代码块。

### 阶段 2：增强 warp normalizer

目标：让 evcod 的 `payload` 更接近 `paseo` 的 `ToolCallDetail`，从源头提高渲染质量。

建议新增或改造：

- `evcod_warp/src/tool-detail.js`
- `evcod_warp/src/normalizer.js`
- `evcod_warp/test/normalizer.test.js`

具体工作：

1. 参考 `paseo` provider parser，识别常见工具名：
   - shell: `Bash/shell/bash/exec/exec_command/command`
   - read: `Read/read/read_file/view_file`
   - write: `Write/write/write_file/create_file`
   - edit: `Edit/MultiEdit/edit/apply_patch/apply_diff/str_replace_editor`
   - search: `WebSearch/web_search/search/Grep/grep/Glob/glob`
   - fetch: `WebFetch/web_fetch/webfetch`

2. 对 Claude/Codex/OpenCode/Qwen/Gemini 输出生成 `payload.toolDetail`。

3. 对 edit/write 生成可渲染 diff：
   - `old_string/new_string` -> line diff。
   - `unifiedDiff` 原样传递。
   - `apply_patch` 文本转换为统一 diff。

4. 对 shell 生成：
   - `command`
   - `cwd`
   - `output`
   - `exitCode`

5. 对 unknown 保持降级：
   - `toolDetail: { type: 'unknown', input, output }`
   - 不因为解析失败丢消息。

### 阶段 3：替换 Chat 渲染组件

目标：把当前 `MessageCard/ToolCard/ThinkingMessage` 升级为 paseo-like UI。

建议新增：

- `evcod/webui/src/components/chat/ChatStreamView.tsx`
- `evcod/webui/src/components/chat/UserMessageBubble.tsx`
- `evcod/webui/src/components/chat/AssistantMessage.tsx`
- `evcod/webui/src/components/chat/ToolCallBadge.tsx`
- `evcod/webui/src/components/chat/ToolCallDetails.tsx`
- `evcod/webui/src/components/chat/ThoughtBadge.tsx`
- `evcod/webui/src/components/chat/TurnFooter.tsx`
- `evcod/webui/src/components/chat/ActivityLog.tsx`

交互要求：

1. User message：
   - 右侧气泡或明显用户侧布局。
   - 同一用户连续消息紧凑分组。
   - hover 时显示复制/时间。

2. Assistant message：
   - 不要做笨重卡片。
   - Markdown block 分段渲染。
   - code block 支持高亮和复制。
   - inline file path 可点击打开本项目文件面板。

3. Thought：
   - 以工具序列里的 `thinking` badge 呈现。
   - streaming 时显示运行态，完成后可折叠。

4. Tool call：
   - 以 `ExpandableBadge` 风格展示。
   - 标题显示工具名，副标题显示摘要。
   - running/completed/failed/canceled 有明确状态。
   - 桌面端内联展开详情。

5. Tool details：
   - shell：命令 + 输出。
   - read：文件路径 + 内容。
   - edit/write：diff 或写入内容。
   - search/fetch：查询、结果、链接。
   - unknown：JSON 输入输出降级。

6. Turn footer：
   - running 显示工作中和耗时。
   - completed 显示完成时间、耗时、复制 assistant turn。

### 阶段 4：滚动与流式体验

目标：参考 `paseo` 改善大历史和流式体验，但不必第一阶段就上完整虚拟列表。

建议顺序：

1. 保留当前自动滚到底，但增加“用户不在底部时不要强制滚动”的判断。
2. 加入 bottom anchor。
3. 历史超过阈值后再引入轻量虚拟列表。
4. 对正在流式的 assistant 最后一段单独刷新，避免整页抖动。

### 阶段 5：可选高级功能

这些不是首轮必做：

- pending permission card。
- image attachment preview。
- compaction marker。
- rewind controls。
- mobile sheet 交互。
- 多 provider model/mode 控件深度对齐。

## 9. 测试计划

后端 Go 测试：

- `ChatService.Send` 仍只保存 user message 并发布 `turn.requested`。
- `AppendMessageDelta` 仍能合并 payload。
- `AgentSession` lock conflict/release/cancel 不变。

warp Node 测试：

- Claude/Codex/OpenCode/Qwen/Gemini normalizer 输出 `toolDetail`。
- tool running/completed/failed/canceled 生命周期可合并。
- Web echo 不重复。
- terminal-origin user message 仍写回 core，source 为 `terminal`。
- pending Web prompts 在 native agent ready 后按顺序注入。

前端单元测试：

- `ChatMessage[] -> EvcodStreamItem[]` 映射。
- tool_call/tool_result 合并。
- assistant markdown block 拆分。
- thought streaming -> ready。
- usage 映射到 turn footer。
- pane 级 conversation/mode 独立。

E2E 测试：

- 新建 pane，terminal 正常输入输出。
- 在 Chat 发送 prompt，terminal 中能看到 wrapper/native 处理。
- terminal 直接输入 prompt，Chat 出现 terminal-origin user message 和 assistant response。
- pane A 绑定 Chat，pane B 保持 terminal，互不污染。
- Chat/Terminal 来回切换后 xterm 不重建丢内容。
- tool call、diff、usage、error、reasoning 都能渲染。

## 10. 风险与规避

| 风险 | 影响 | 规避 |
| --- | --- | --- |
| 直接替换 ConversationView 导致 pane 同步丢失 | 破坏核心体验 | 先做 adapter，保留 App/store/PaneTabs 逻辑 |
| normalizer 过度改造导致 transcript mirror 丢消息 | Chat 不完整 | unknown 降级，新增测试覆盖每个 agent |
| tool_call/result 合并 key 不稳定 | 工具卡片重复或错配 | 统一 `toolCallId/call_id/id` 兜底策略 |
| 流式 block 拆分破坏 Markdown fence | 代码块显示错乱 | 参考 `splitMarkdownBlocks`，仅在安全边界拆分 |
| 滚动策略强制抢位置 | 用户读历史时跳到底 | 增加 near-bottom 判断 |
| 引入 paseo 依赖过多 | 构建复杂度上升 | 只迁移思想和小工具函数，不引入 React Native/Unistyles |

## 11. 验收标准

完成后应满足：

1. Chat 外观和交互接近 `paseo`：
   - 用户消息、assistant 消息、thinking、tool、diff、usage、error 的层级清晰。
   - 工具调用以紧凑 badge/详情呈现，不再是简单 JSON 卡片。
   - Markdown、代码块、inline file link 更接近 `paseo`。

2. 消息解析接近 `paseo`：
   - 不同 agent 的工具事件归一成稳定 detail 类型。
   - tool lifecycle 能合并。
   - reasoning 和 assistant streaming 有合理生命周期。

3. evcod 原有特性不回退：
   - terminal/chat 随时切换。
   - Web prompt 注入 terminal。
   - terminal-origin prompt mirror 到 Chat。
   - 双边 message 去重。
   - session lock 控制权语义不变。

## 12. 推荐实施顺序

推荐按以下顺序落地：

1. 新增前端 chat stream adapter 和测试，不动 UI 外观。
2. 增强 `evcod_warp` 的 tool detail normalizer 和测试。
3. 新增 paseo-like Chat 子组件，并让 `ConversationView` 调用新 `ChatStreamView`。
4. 改造 CSS，使 Chat 区视觉贴近 `paseo`，同时保持 evcod 布局中的 pane strip、titlebar、right panel。
5. 增加滚动/bottom anchor/turn footer。
6. 跑 Go、Node、Web E2E 测试，确认 terminal/chat 双边同步没有回归。

总体上，这次对齐应被视为 “Chat 渲染与解析层升级”，不是 “把 evcod 改成 paseo”。这样既能得到 `paseo` 的高质量 Chat 体验，又能保留 evcod 当前最有价值的 terminal-first 双视图能力。
