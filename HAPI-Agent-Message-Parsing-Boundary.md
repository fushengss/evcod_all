# HAPI 的全部 AI Agent 消息解析都是包装器实现的吗？

> 主题：解析边界在哪一层？Hub 是否解析协议？Web 是否解析协议？

---

## 0. 一句话

**是的，所有 AI agent 协议解析都在 CLI 包装器里完成**。Hub 只接已归一化的 `content` 落库 + 广播；Web 只做"信封展开"决定走哪条展示路径，**不解析 agent 协议**。

---

## 1. 全局解析边界

```mermaid
flowchart LR
    subgraph CLI["CLI 包装器（解析）"]
        C1["claude/<br/>sdk/query.ts<br/>+ sdkToLogConverter.ts"]
        C2["codex/<br/>私有 parser"]
        C3["agent/backends/acp/<br/>AcpStdioTransport<br/>+ AcpMessageHandler<br/>+ AcpSdkBackend"]
    end
    subgraph HUB["Hub（不解析）"]
        H1["sessionHandlers.ts<br/>接 socket 'message'<br/>直接 addMessage(content)"]
        H2["messageService.ts<br/>过滤 + 广播"]
    end
    subgraph WEB["Web（不解析协议）"]
        W1["normalize.ts<br/>信envelope 展开"]
        W2["normalizeAgent.ts<br/>output→Claude<br/>agent→Codex/ACP"]
        W3["reducer.ts<br/>tracer → timeline → reconcile → toolGroups"]
    end

    C1 -->|role:'agent', content:{type:'output', data:body}| H1
    C2 -->|role:'agent', content:{type:'agent', data:body}| H1
    C3 -->|role:'agent', content:{type:'agent', data:body}| H1
    H1 --> H2
    H2 -->|"SSE message-received"| W1
    W1 --> W2
    W3
    W2 --> W3
```

---

## 2. 三层职责严格分离

| 层 | 职责 | 知道什么 |
|----|------|----------|
| **CLI 包装器** | spawn + 协议解析 + 归一化为 `MessageContent` | 每个 agent 的私有协议（Claude JSONL / Codex / ACP） |
| **Hub** | 落库 + 广播 + 过滤冗余 | **不知道** agent 协议；只认 `role` / `content` / `meta` |
| **Web** | 信封展开 + 展示归一化 | 只知道 2 种 envelope（`output` = Claude，`agent` = Codex/ACP）；不解协议 |

---

## 3. 三套不同的解析器

### 3.1 Claude 解析链

```mermaid
flowchart TD
    P1[claude 子进程<br/>--output-format=stream-json]
    P2["query.ts:readMessages<br/>readline + JSON.parse"]
    P3{"派发<br/>type 字段"}
    P4["control_response<br/>pendingControlResponses"]
    P5["control_request<br/>can_use_tool"]
    P6[inputStream.enqueue<br/>异步队列]
    P7["for await SDKMessage"]
    P8["claudeRemote.ts<br/>handler 派发"]
    P9["sdkToLogConverter.ts:convert<br/>维护 lastUuid / sidechainLastUUID"]
    P10["session.sendClaudeSessionMessage<br/>→ role:'agent' / type:'output'"]

    P1 --> P2 --> P3
    P3 -->|control_response| P4
    P3 -->|control_request| P5
    P3 -->|其它| P6 --> P7 --> P8
    P8 --> P9 --> P10
```

关键文件：

- `cli/src/claude/sdk/query.ts` — stdio JSONL → `SDKMessage` 流
- `cli/src/claude/sdk/stream.ts` — 异步队列桥
- `cli/src/claude/sdk/types.ts` — `SDKMessage` 类型定义
- `cli/src/claude/utils/sdkToLogConverter.ts:convert` — **核心解析器**：
  - 维护 `lastUuid` + `sidechainLastUUID` 父子链
  - 缓存 `resolvedModel` / `contextWindow`
  - `rate_limit_event` 转 `Claude AI usage limit warning|ts|pct|type` 文本
  - 未完成 tool 补 `generateInterruptedToolResult`
- `cli/src/claude/utils/permissionHandler.ts` — `BasePermissionHandler` 解析：
  - `Bash` → `allowedBashLiterals` + `allowedBashPrefixes`
  - `acceptEdits` 自动 allow Edit 类工具
  - `AskUserQuestion` 答案 shape 转换

### 3.2 Codex 解析链

```mermaid
flowchart TD
    P1[codex 子进程<br/>私有协议]
    P2["codex/<br/>协议解析器"]
    P3["convertAgentMessage<br/>agent/messageConverter.ts"]
    P4["session.sendAgentMessage<br/>→ role:'agent' / type:'agent'"]

    P1 --> P2 --> P3 --> P4
```

Codex 走通用 `AgentBackend` 接口，解析后的 `AgentMessage` 直接走 `convertAgentMessage` 转换器。

### 3.3 ACP 解析链（Gemini / Kimi / Opencode / Cursor）

```mermaid
flowchart TD
    P1[agent 子进程<br/>JSON-RPC 2.0 over stdio]
    P2["AcpStdioTransport<br/>行缓冲 JSON-RPC"]
    P3["AcpMessageHandler<br/>5 类 sessionUpdate 派发"]
    P4["AcpSdkBackend.prompt<br/>drainLateBuffers"]
    P5[emit AgentMessage]
    P6["convertAgentMessage<br/>messageConverter.ts"]
    P7["session.sendAgentMessage<br/>→ role:'agent' / type:'agent'"]

    P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7
```

5 类 `sessionUpdate`：

| 类型 | 处理 |
|------|------|
| `agent_message_chunk` | 文本累积去重（前缀/后缀/重叠 `getSuffixPrefixOverlap`） |
| `agent_thought_chunk` | 256ms 节流带 `streamId` |
| `tool_call` | `deriveToolNameWithSource` + 3 路 input |
| `tool_call_update` | `isStaleDerivedInput` + `hoistDiffContentIntoInput` |
| `plan` | entries 数组 |

特殊处理：

- **Gemini** `_meta.kind='add'|'modify'` → 提升为 Claude 风格 Write/Edit
- **Kimi** input 走 `extractJsonInputFromContent` 路径
- `drainBuffers` 强制 reasoning → text 顺序
- `flushReasoning` 白空块丢弃

---

## 4. Hub 不解析的证据

`hub/src/socket/handlers/cli/sessionHandlers.ts` 的 `message` 处理器：

```ts
socket.on('message', (data) => {
    const parsed = messageSchema.safeParse(data)  // 只校验 envelope shape
    // ... 直接 store.messages.addMessage(sid, content, localId)
    // ... 直接 io.to('session:').emit('update', {t:'new-message', message})
})
```

`messageSchema` 只校验 `{sid, message: {role, content, meta?}}` 的**外壳**，不深入 `content` 内部。

`content` 直接以 JSON 存 SQLite `messages.content` 列。Hub 端**完全没有 Claude/Codex/ACP 的协议概念**。

```mermaid
flowchart LR
    CLI[CLI 包装器] -->|socket 'message'<br/>{sid, message: content}| VAL{messageSchema<br/>.safeParse}
    VAL -->|成功| ADD[store.messages.addMessage]
    ADD --> SQL[(SQLite messages.content<br/>JSON 列直接存)]
    ADD -->|同步| F1[extractTodoWriteTodos<br/>→ setSessionTodos]
    ADD -->|同步| F2[extractTeamState<br/>→ setSessionTeamState]
    ADD -->|同步| F3[extractBackgroundTaskDelta<br/>→ onBackgroundTaskDelta]
    ADD -->|广播| EM[io.to 'session:'<br/>emit update t:new-message]
    EM -->|同步| SSE[publisher.emit<br/>type:message-received]
```

旁路抽取是「次要 parser」——和协议解析**不重叠**：

| 抽取器 | 文件 | 作用 |
|--------|------|------|
| `extractTodoWriteTodosFromMessageContent` | `hub/src/sync/todos.ts` | 从 `TodoWrite` tool 抽 todo 列表 |
| `extractTeamStateFromMessageContent` | `hub/src/sync/teams.ts` | 从 team 工具抽 team state |
| `extractBackgroundTaskDelta` | `hub/src/sync/backgroundTasks.ts` | 抽 background task 计数变化 |
| `isRedundantGoalStatusEventContent` | `shared/src/messages.ts` | 过滤 `Goal cleared` 等冗余事件 |

这些只是「看到特定 content 模式就抽出来」，**不解释 agent 流协议**。

---

## 5. Web 层的「信封展开」是展示归一化，不是协议解析

```mermaid
flowchart TD
    M["DecryptedMessage<br/>{id, seq, content}"]
    N1["unwrapRoleWrappedRecordEnvelope<br/>支持 3 种信封"]
    N2{role}
    N3["normalizeUserRecord<br/>→ 文本+attachments"]
    N4["isSkippableAgentContent<br/>过滤 meta/compact/non-visible"]
    N5{content.type}
    N6["output<br/>= Claude JSONL"]
    N7["agent<br/>= Codex/ACP AgentMessage"]
    N8["event<br/>switch/ready/permission-mode-changed"]

    M --> N1 --> N2
    N2 -->|user| N3
    N2 -->|agent| N4 --> N5
    N5 -->|output| N6
    N5 -->|agent| N7
    N5 -->|event| N8
```

Web 层**只认 2 种 envelope**：

- `content.type === 'output'` → Claude（`normalizeAssistantOutput` 内部按数组分派 text/thinking/tool_use/tool_result）
- `content.type === 'agent'` → Codex / ACP（`normalizeCodexTokenUsage` / `parseCodexReviewMessage` / `parseMessageAsEvent`）

Web **不读 `data` 字段里的 agent 私有协议细节**——它只读 CLI 已经填好的、归一化过的 `AgentMessage` 字段（`text` / `reasoning` / `tool_call` / `tool_result` / `usage` / `plan` 等）。

---

## 6. 为什么这么分

| 优点 | 说明 |
|------|------|
| **Hub 通用** | 接任何 agent 不需要改 hub，CLI 把协议转成通用 `MessageContent` 即可 |
| **Web 通用** | 接任何 agent 不需要改 web 渲染层 |
| **回放一致** | 落库的是已归一化的 content，重放 / SSE / REST 都不需要再解析 |
| **可单测** | CLI 解析器单测可以 mock child process；Hub/Web 只需要拿到 `MessageContent` 数组测即可 |
| **可替换** | 加新 agent 只动 `cli/src/agent/backends/<新>`，hub/web/共享层零改动 |

---

## 7. 加新 agent 时的「解析边界」

```mermaid
flowchart LR
    subgraph My["新 agent 后端"]
        M1["spawn 子进程"]
        M2["写自家 parser<br/>(同 Claude / ACP 模式)"]
        M3["转 AgentMessage 通用类型"]
    end
    Hub[Hub] -->|不动| x1[✓]
    Web[Web] -->|不动| x2[✓]
    Shared[Shared] -->|不动| x3[✓]
    M3 -->|content:{type:'agent', data:AgentMessage}| Hub
```

新 agent 的「解析边界」**严格在 CLI 包装器里**——把任何私有协议转成 4 种通用 `MessageContent`：

```ts
// Hub 看到的 4 种 envelope（cli/src/api/types.ts）
type MessageContent =
    | { role:'user',  content: { type:'text',   text, attachments? }, meta }
    | { role:'agent', content: { type:'output', data: any },          meta }  // Claude
    | { role:'agent', content: { type:'agent',  data: any },          meta }  // Codex/ACP
    | { role:'agent', content: { type:'event',  data: any },          meta }  // session-event
```

外加 5 个 `AGENT_MESSAGE_PAYLOAD_TYPE` 内部细分 type：

```
token_count / tool-call / tool-call-result / plan / plan_update
reasoning / context_compacted / generated-image
thread_goal_updated / thread_goal_cleared
agent-run-start / agent-run-update / agent-run-trace
codex-review
```

---

## 8. 总结

- ✓ **是的**，所有 agent 协议解析都在 CLI 包装器
- ✓ Hub 只接「已归一化的 envelope」落库 + 广播
- ✓ Web 只做「信封展开 + 展示归一化」，不解协议
- ✓ 三套解析器：Claude（stdio JSONL）/ Codex（私有）/ ACP（JSON-RPC 2.0）
- ✓ 加新 agent 只需在 CLI 写 backend + parser，hub/web/shared 零改动
- ✓ 这种分层让 hub 可以独立演化（落库、SSE、REST 不需要随 agent 协议变）
