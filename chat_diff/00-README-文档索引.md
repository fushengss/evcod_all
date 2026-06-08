# chat_diff 文档索引

本目录用于对比当前项目 `evcod` / `evcod_warp` 的 Chat 实现，与两个参考项目 `参考项目/hapi`、`参考项目/AionUi-2.1.9` 的技术路线差异。重点不是泛泛比较 UI，而是解释：消息从哪里来、如何进入会话、如何流式合并、如何与终端同步，以及这些架构选择为什么会造成不同的显示效果和行为边界。

## 文档列表

| 文件 | 主题 | 主要问题 |
| --- | --- | --- |
| `01-evcod-chat-架构与消息模型.md` | 当前项目 Chat 架构 | Go core、REST/WS、`ChatMessage`、`AgentSession`、事件模型 |
| `02-evcod-Chat到终端与终端到Chat双向同步.md` | 双向同步 | Web Chat -> terminal、terminal -> Chat、native TUI transcript mirror、opencode 特殊路径 |
| `03-evcod-chat界面消息渲染-过程渲染与结果渲染.md` | UI 渲染 | `ConversationView`、`messageParts`、过程/结果消息、terminal 渲染 |
| `04-HAPI技术路线对比.md` | HAPI 对比 | CLI/Hub/Web、Socket.IO、SSE、队列确认、远程终端 |
| `05-AionUi技术路线对比.md` | AionUi 对比 | Electron/aioncore、HTTP+WS、`IResponseMessage -> TMessage`、ACP/aionrs |
| `06-三方技术选型矩阵与可复刻建议.md` | 选型与建议 | 三方矩阵、可借鉴能力、迁移优先级 |
| `07-差异成因-技术路线如何影响显示与行为.md` | 差异成因 | 为什么同样是 Chat，三者显示、时序、状态、失败模式不同 |

## 代码范围

当前项目主要路径：

- `evcod/core/internal/domain/models.go`
- `evcod/core/internal/api/router.go`
- `evcod/core/internal/services/services.go`
- `evcod/webui/src/App.tsx`
- `evcod/webui/src/api.ts`
- `evcod/webui/src/components/ConversationView.tsx`
- `evcod/webui/src/components/TerminalView.tsx`
- `evcod/webui/src/messageParts.ts`
- `evcod_warp/src/core-bridge.js`
- `evcod_warp/src/session-controller.js`
- `evcod_warp/src/native-agent.js`
- `evcod_warp/src/normalizer.js`
- `evcod_warp/src/opencode-tui.js`
- `evcod_warp/src/opencode-server.js`

HAPI 参考路径：

- `参考项目/hapi/AGENTS.md`
- `参考项目/hapi/shared/src/socket.ts`
- `参考项目/hapi/hub/src/socket/handlers/cli/sessionHandlers.ts`
- `参考项目/hapi/hub/src/web/routes/messages.ts`
- `参考项目/hapi/hub/src/sync/messageService.ts`
- `参考项目/hapi/web/src/hooks/useSSE.ts`
- `参考项目/hapi/web/src/lib/message-window-store.ts`
- `参考项目/hapi/web/src/components/SessionChat.tsx`
- `参考项目/hapi/web/src/routes/sessions/terminal.tsx`
- `参考项目/hapi/web/src/hooks/useTerminalSocket.ts`

AionUi 参考路径：

- `参考项目/AionUi-2.1.9/packages/desktop/src/common/adapter/ipcBridge.ts`
- `参考项目/AionUi-2.1.9/packages/desktop/src/common/chat/chatLib.ts`
- `参考项目/AionUi-2.1.9/packages/desktop/src/renderer/pages/conversation/components/ChatConversation.tsx`
- `参考项目/AionUi-2.1.9/packages/desktop/src/renderer/pages/conversation/platforms/acp/useAcpMessage.ts`
- `参考项目/AionUi-2.1.9/packages/desktop/src/renderer/pages/conversation/platforms/acp/AcpSendBox.tsx`
- `参考项目/AionUi-2.1.9/packages/desktop/src/renderer/pages/conversation/platforms/aionrs/useAionrsMessage.ts`
- `参考项目/AionUi-2.1.9/packages/desktop/src/renderer/pages/conversation/platforms/aionrs/AionrsSendBox.tsx`
- `参考项目/AionUi-2.1.9/packages/desktop/src/renderer/pages/conversation/Messages/hooks.ts`
- `参考项目/AionUi-2.1.9/packages/desktop/src/renderer/pages/conversation/Messages/MessageList.tsx`
- `参考项目/AionUi-2.1.9/packages/desktop/src/renderer/pages/conversation/Messages/components/MessageThinking.tsx`
- `参考项目/AionUi-2.1.9/packages/desktop/src/renderer/pages/conversation/Messages/components/MessageToolGroup.tsx`

## 术语约定

- Chat：结构化对话消息列表，通常按 role/kind/status/render component 展示。
- Terminal：真实 PTY/xterm 终端视图，主要承载字节流、ANSI 控制序列和交互输入。
- Core：当前项目的 Go 后端，负责 REST、WebSocket、存储、终端进程和会话锁。
- Warp：`evcod_warp`，负责把不同 agent CLI/协议规范化后写回 core。
- Web-origin turn：用户在 Web Chat 输入框发送的 turn。
- Terminal-origin turn：用户在真实终端里直接输入 native CLI 的 turn。
- Structured stream：后端直接发出类型化事件，如 content、thinking、tool_call、tool_group、plan、usage。
- Transcript mirror：不直接控制模型协议，而是读取 native CLI 的 transcript/JSONL 文件，将记录翻译为 Chat 消息。

## 总体结论

当前项目的核心优势是“真实终端优先”：Go core 自己持有 PTY，Web 端 xterm 看到的是实际终端输出；`evcod_warp` 通过 transcript 或后端事件把 native agent 的结果同步到 Chat。这使它能保留 Claude/Codex/Gemini/Qwen 等 TUI 的原生体验，但 Chat 渲染质量取决于 normalizer 能从 transcript 中提取多少结构化信息。

HAPI 更像“远程控制与同步 Hub”：CLI 是 agent 执行端，Hub 是消息/队列/SSE/Socket.IO 协调端，Web 端有更强的 pending/queued/ack 语义。它对离线、排队、多端状态同步更成熟，但终端与 Chat 之间不是当前项目这种本地 Go core 直接 PTY 的模型。

AionUi 更像“桌面结构化协议客户端”：Electron 通过 IPC/HTTP/WS 接入 aioncore 或 ACP，直接消费结构化 `IResponseMessage`，再转换为 UI `TMessage`。它的 thinking、tool、permission、plan、usage UI 更细腻，合并和去重更强，但主要不是以真实 terminal mirror 为中心。
