# evcod_warp AI Agent 双端同步计划

## Summary

采用用户已确认的方案：**所有 agent 必须通过 `evcod-warp` 启动；CORE 只做最小通信/持久化补齐**。不尝试附着已独立运行的原生 `claude/codex/opencode` 进程。

执行阶段第一步先把本计划保存为 `evcod_warp/docs/AIAGENT_SYNC_PLAN.md`，并在文档中维护任务清单。每完成一项实现或验证，都同步把对应 `[ ]` 改为 `[x]`。

当前只读检查发现：

- `evcod_warp` 目前只有 `package.json`，适合作为新 wrapper 项目承接 HAPI 的 TypeScript 工厂模式。
- HAPI 的关键边界是：wrapper/CLI 解析 agent 协议，Hub/CORE 只接归一化 envelope。
- `evcod/core` 当前 `go test ./...` 失败，原因是 `router.go` 注册了 `/ws/relay`，但 `relayWebsocket` 未实现。
- `ChatService.Send` 目前只是写入 user 消息和固定 assistant 占位回复，需要改成真实 agent 输入通道。

## Key Changes

- CORE 保持“通信核心”职责，只新增必要能力：
  - 补齐 `/ws/relay`，至少实现 authenticated event relay，先解决编译失败。
  - 扩展 `ChatMessage`：保留 `content` 字符串兼容旧 UI，新增可选 `seq`、`turnId`、`source`、`status`、`payload`。
  - 将 `POST /api/conversations/:id/messages` 改为只写入 user 消息并广播，不再生成固定 assistant 回复。
  - 新增 wrapper 入站接口：创建 agent 消息、追加流式 delta、更新状态、结束 turn。
  - 新增 `AgentSession`/binding 状态：`conversationId`、`paneId`、`agentType`、`status`、`lockOwner`、`lockVersion`。
  - 终端环境注入 `EVCOD_PANE_ID`、`EVCOD_CORE_URL`、必要的本地鉴权信息，供 `evcod-warp` 自动绑定。

- `evcod_warp` 使用工厂模式实现 agent 抽象：
  - `AgentBackend` 接口：`initialize`、`newSession`、`prompt`、`cancelPrompt`、`respondToPermission`、`disconnect`。
  - `AgentRegistry`：`register(agentType, factory)`、`create(agentType)`、`list()`。
  - `TransportFactory`：支持 stdio JSONL、JSON-RPC 2.0 over stdio、Codex 私有协议。
  - `CoreBridge`：封装 CORE REST、WebSocket 事件订阅、消息 ingest、lock 更新。
  - `SessionController`：维护 conversation/terminal 绑定、输入队列、锁、turn 生命周期和取消。
  - `MessageNormalizer`：把 Claude/Codex/OpenCode 输出统一为 `AgentMessage`，再转 CORE chat 消息。

- Agent 支持顺序：
  - 先实现 `fake` backend，用于稳定测试完整链路。
  - 实现 `claude` backend：参考 HAPI `claude/sdk/query.ts`，spawn `claude` 并解析 stream-json。
  - 实现 `opencode` backend：优先走 ACP/stdio JSON-RPC；如本机版本不支持 ACP，则提示不可用。
  - 实现 `codex` backend：参考 HAPI Codex event converter，先覆盖 text/reasoning/tool/usage/error，复杂权限和 resume 后续补齐。

- Web UI 补齐：
  - Conversation 视图增加 agent 选择、启动/绑定状态、锁定提示、取消按钮。
  - Web 发送消息时进入 `lockOwner=web`，terminal 输入被 wrapper 拒绝或排队。
  - Terminal 输入时进入 `lockOwner=terminal`，Web composer 禁用但继续显示流式进度。
  - 渲染 `text`、`reasoning`、`tool_call`、`tool_result`、`usage`、`plan`、`error`。
  - 保留现有 `message.stream` 兼容，同时支持新的 delta/status 事件。

## Data Flow

- 终端启动：用户运行 `evcod-warp claude|codex|opencode`，wrapper 从环境或参数读取 CORE 连接，创建/绑定 conversation 与 terminal pane，然后启动 agent backend。
- 网页启动：Web 创建 conversation 和 terminal pane，把 `evcod-warp <agent> --conversation <id>` 写入该 pane，由 wrapper 接管并绑定。
- Web 输入：Web 写 user message 到 CORE，wrapper 收到事件后获取锁，转给 agent，持续写回 assistant/tool/progress 消息。
- Terminal 输入：wrapper 在终端读取用户输入，先写 user message 到 CORE，再转给 agent；Web 同步显示该输入和后续进度。
- 任一侧操作时，另一侧显示 locked/running 状态；turn complete、cancel 或 error 后释放锁。

## Performance Rules

- 文本流式 delta 按 `50-100ms` 或 `2-4KB` 批量发送，避免逐 token 写 CORE。
- reasoning/thinking 按约 `250ms` 节流。
- tool update 按 `toolCallId + status` 去重，只发送状态变化。
- 单帧 payload 目标小于 `16KB`，超出拆分。
- CORE 持久化最终消息和关键状态，瞬时进度可用事件流；断线后通过 message seq 重新拉取。
- 在 2Mbps 网络下优先保证文本和状态流畅，终端 VT 输出继续使用现有 base64 snapshot/ring buffer 策略。

## Task Checklist

- [x] 创建 `evcod_warp/docs/AIAGENT_SYNC_PLAN.md` 并写入本计划。
- [x] 补齐 CORE `/ws/relay`，让 `go test ./...` 至少恢复编译通过。
- [x] 扩展 CORE conversation message schema、store、REST 和事件。
- [x] 增加 CORE agent session binding 与 lock 状态接口。
- [x] 改造 `ChatService.Send`，移除固定 assistant 占位回复。
- [x] 搭建 `evcod_warp/src` 架构：factory、types、core bridge、session controller。
- [x] 实现 fake backend 并完成端到端链路测试。
- [x] 实现 Claude backend。
- [x] 实现 OpenCode backend。
- [x] 实现 Codex backend 的最小可用解析。
- [x] 补齐 Web UI 启动、绑定、锁定、流式消息和工具展示。
- [x] 增加 Go、Node、Web UI、E2E 测试。
- [x] 用真实 `claude/codex/opencode` 做手工 smoke test，并更新文档勾选状态。

## Verification Notes

- `go test ./...` passed for CORE.
- `npm test` passed for `evcod_warp` with 12 tests, including terminal-origin relay echo de-dupe and ACP user-echo suppression.
- `npm run build` passed for Web UI.
- Live CORE smoke passed against `http://127.0.0.1:10065`.
- Fake agent E2E passed through real CORE REST/WebSocket.
- Browser E2E smoke/full-flow/feature-flow passed on `EVCOD_WEB_URL=http://127.0.0.1:10067` because local port `10066` was already occupied.
- Manual PowerShell full-flow passed on `EVCOD_CORE_URL=http://127.0.0.1:10065` and `EVCOD_WEB_URL=http://127.0.0.1:10068`; temporary CORE/Web processes were cleaned up.
- Strict full verification passed on `EVCOD_CORE_URL=http://127.0.0.1:10165` and `EVCOD_WEB_URL=http://127.0.0.1:10166`: Go test/build, core API smoke, `evcod_warp` tests, fake agent E2E, Web build, and browser smoke/full-flow/feature-flow/agent-pane E2E.
- Browser `agent-pane` E2E verifies plain terminal input, pane-scoped Chat/Terminal switching, wrapper launch from Chat, Web-to-wrapper message sync, and parsed thinking/tool/usage rendering.
- Real OpenCode prompt smoke passed on the live demo: `evcod-warp opencode` returned `EVCOD_PATCH_OK` with separate User, Thinking, and Assistant messages.

## Test Plan

- CORE：`go test ./...`、REST handler tests、store tests、lock race tests。
- `evcod_warp`：Node test 覆盖 factory 注册、CoreBridge mock、fake agent、Claude JSONL fixture、ACP fixture、lock acquire/release。
- Web：`npm run build`，并扩展 smoke/full-flow 覆盖启动 agent、Web 输入、terminal 输入、锁定状态、流式展示。
- E2E：用 fake agent 验证 Web/terminal 双向同步；真实 agent 只做安装存在时的可选 smoke。

## Assumptions

- 不支持附着已经绕过 `evcod-warp` 启动的原生 agent 进程。
- CORE 不解析 Claude/Codex/OpenCode 私有协议。
- `evcod_warp` 是唯一 agent 协议解析层，也是锁和输入仲裁的主控层。
- 先实现单 wrapper 单 session 的可靠模型；多 wrapper 争抢同一会话只通过 CORE lock 拒绝。
