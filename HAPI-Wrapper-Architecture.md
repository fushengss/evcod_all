# HAPI 是不是包装器？非 npm 项目能不能包？

> 主题：HAPI 与底层 agent 的关系——是包装吗？多了一层什么？哪些 agent 能包？

---

## 0. 一句话

**是的，本质是包装器**——HAPI 不改 Claude / Codex / Gemini 一行代码，spawn 它们当子进程，把 stdio 上跑的协议透到 hub/web。**任何有 IPC 通道的 agent 都能包**（npm / 二进制 / 服务 / 任何 runtime）。

---

## 1. 本质链路

```
终端用户 → hapi claude → spawn('claude', [...], stdio:pipe) → 原生 Claude
                                       ↑                                  ↓
                              wrapper 读 JSONL                       原生输出
                                       ↓
                                  socket.io → hub → SSE → web
```

用户实际跑的还是 `claude` 二进制。HAPI 加了一层包装把它的 I/O 打包装给其他进程（hub / web / 手机），但**原生体验不变**——CLI 本地跑几乎和直接敲 `claude` 一样。

---

## 2. 不只是透传——包装层加了什么

```mermaid
flowchart LR
    subgraph Raw["原生 claude"]
        R1[stdio JSONL]
        R2[本地终端]
    end
    subgraph Wrap["HAPI 包装层"]
        W1[Session 持久化]
        W2[Web 实时控制]
        W3[权限弹窗]
        W4[状态广播]
        W5[多 session 管理]
        W6[调度消息]
        W7[取消 + 防重]
        W8[跨设备同步]
        W9[嵌入终端]
        W10[文件浏览]
        W11[Todo / team / background 旁路]
    end
    Raw --> Wrap
    Wrap --> HUB[hub + web + 手机]
```

| 加的层 | 作用 |
|--------|------|
| Session 持久化 | hub SQLite 存全量 transcript，跨重启可恢复 |
| Web 实时控制 | 手机/浏览器直接接管 CLI 上的 session |
| 权限弹窗 | 终端里没 UI，web 有 UI；`AskUserQuestion` 变 web form |
| 状态广播 | thinking / model / effort / 上下文用量实时同步到所有 tab |
| 多 session | 一台机器跑多个 session 同时跑 |
| 调度消息 | 未来时间投递（`scheduled_at`） |
| 取消 + 防重 | scheduled mature + cancel race + versioned ack |
| 跨设备同步 | web → CLI → claude → CLI → hub → web 全双工 |
| 嵌入终端 | web 嵌一个 xterm 接到 CLI 的 bash |
| 文件浏览 | 看 CLI 机器上的项目文件 |
| Todo / team / background task 旁路抽取 | 不在 JSONL 主线内但要展示 |

`AcceptEditions` / `bypassPermissions` 这些 Claude 原生的 flag 也支持，但**远端审批**只能 web 端弹。

---

## 3. 不限 npm 项目——按 agent 的 IPC 协议分类

HAPI 已经包装了 6 个 agent，**机制各不相同**：

```mermaid
flowchart TD
    H[hapi CLI]

    H --> C[claude]
    H --> CX[codex]
    H --> G[gemini]
    H --> K[kimi]
    H --> OC[opencode]
    H --> CR[cursor]

    C -->|stdio JSONL stream + hooks| P1["Claude SDK 协议<br/>--output-format=stream-json"]
    CX -->|私有 JSONL| P2[Codex 协议]
    G -->|JSON-RPC 2.0 over stdio| P3["ACP<br/>(Anthropic 标准)"]
    K -->|JSON-RPC 2.0 over stdio| P3
    OC -->|JSON-RPC 2.0 over stdio| P3
    CR -->|JSON-RPC 2.0 over stdio| P3
```

| 协议 | 用到的 agent | 实现路径 |
|------|--------------|----------|
| **Claude SDK 协议**（`--output-format=stream-json`） | Claude Code | `cli/src/claude/sdk/{query,stream,types}.ts` |
| **Codex 协议**（私有） | Codex | `cli/src/codex/` |
| **ACP**（Anthropic 推的 Agent Client Protocol，JSON-RPC 2.0 over stdio） | Gemini / Kimi / Opencode / Cursor | `cli/src/agent/backends/acp/{AcpSdkBackend, AcpMessageHandler, AcpStdioTransport}.ts` |

ACP 后端目录结构：

```
cli/src/agent/backends/acp/
  AcpSdkBackend.ts        # AgentBackend 接口实现
  AcpMessageHandler.ts    # 5 类 sessionUpdate 状态机
  AcpStdioTransport.ts    # JSON-RPC 2.0 行缓冲
  constants.ts            # ACP_SESSION_UPDATE_TYPES
```

---

## 4. 包装条件

**一个 agent 能被包装，当且仅当它能暴露某种 IPC 通道**：

```mermaid
flowchart TD
    Q{agent 暴露 IPC?}
    Q -->|stdio + JSONL| Y1[能包: Claude 风格]
    Q -->|stdio + JSON-RPC 2.0| Y2[能包: ACP 风格]
    Q -->|stdio + 私有协议| Y3[能包: 写专用 backend]
    Q -->|HTTP / SSE 端点| Y4[能包: 包装成 backend 内部 fetch]
    Q -->|本地 socket| Y5[能包: 接 socket client]
    Q -->|纯 GUI 无 IPC| N1[不能包]
    Q -->|只能 HTTP 调云端| N2[不能包: 无本地可 spawn 的进程]
```

**与「是不是 npm 项目」无关**——只要：

1. **有可 spawn 的本地进程**（CLI / daemon / 嵌入式 SDK）
2. **进程能持续输出结构化事件**（流、JSON 行、JSON-RPC notification）
3. **可选：进程能接外部输入**（stdin 可写 / MCP server / socket 客户端）

就能包。Opencode、Cursor 都是独立二进制/服务，npm 不 npm 完全不重要。

| 通道类型 | 例子 | 能否包 |
|----------|------|--------|
| stdio + JSONL | Claude Code | ✓ |
| stdio + JSON-RPC 2.0 | ACP agent | ✓ |
| stdio + 私有协议 | Codex | ✓ |
| HTTP / SSE 端点 | Cursor desktop | ✓ |
| 本地 socket | 部分 IDE 插件 | ✓ |
| 纯 GUI 无 IPC | 一些 chat app | ✗ |
| 只能 HTTP 调云端 | GPT web UI | ✗（无本地可 spawn 的进程） |

---

## 5. ACP 是「为这种情况而生」的协议

Anthropic 推 ACP 就是为避免每个 IDE / wrapper 都要适配每个 agent 的私有协议。ACP 标准化了 5 类事件：

```ts
type AcpSessionUpdate =
    | { sessionUpdate: 'agent_message_chunk', content: TextContent }
    | { sessionUpdate: 'agent_thought_chunk', content: TextContent }
    | { sessionUpdate: 'tool_call', id, title, kind, status, rawInput?, content? }
    | { sessionUpdate: 'tool_call_update', toolCallId, status, content?, _meta? }
    | { sessionUpdate: 'plan', entries: PlanEntry[] }
```

`AcpMessageHandler` 5 类分派 + 文本累积去重 + thinking 节流 + tool_call 提升（Gemini `_meta.kind='add'|'modify'` 提升为 Claude 风格 Write/Edit）——这套对所有 ACP agent 通用。

```mermaid
sequenceDiagram
    autonumber
    participant W as HAPI Wrapper
    participant T as AcpStdioTransport
    participant A as ACP Agent<br/>(Gemini/Opencode/...)

    W->>T: new AcpStdioTransport(spawnCmd, args)
    T->>A: spawn(stdio:pipe,pipe,pipe)
    W->>T: send('initialize', {protocolVersion, capabilities})
    T->>A: stdin JSON-RPC request
    A-->>T: stdout JSON-RPC response
    T-->>W: 解析 capabilities

    W->>T: send('session/new', {cwd, mcpServers})
    T->>A: stdin JSON-RPC request
    A-->>T: stdout JSON-RPC response (sessionId)
    T-->>W: newSession ack

    loop 用户多轮对话
        W->>T: send('session/prompt', {messages})
        T->>A: stdin JSON-RPC request
        A-->>T: stdout 多次 notification
        T->>T: AcpMessageHandler.handleUpdate
        Note over T: 5 类派发<br/>text/thought/tool_call/update/plan
        T-->>W: emit AgentMessage
        W-->>W: convertAgentMessage → hub
    end

    A-->>T: session/cancel notification
    T-->>W: 终止当前 prompt
```

---

## 6. 加一个新 agent 的步骤

假设想包一个「myagent」：

```mermaid
flowchart TD
    S1[1. 写 backend<br/>cli/src/agent/backends/myagent/MyAgentBackend.ts]
    S2[2. 注册 factory<br/>cli/src/agent/AgentRegistry.ts]
    S3[3. 加 subcommand<br/>cli/src/commands/myagent.ts<br/>→ runAgentSession]
    S4[4. 注册到命令表<br/>cli/src/commands/registry.ts]
    S5{已支持?}
    S5 -->|ACP agent| S1
    S5 -->|自定义 IPC| S1

    S1 --> S2 --> S3 --> S4
    S4 --> END[完成:<br/>hub 和 web 不动一行]
```

**`MyAgentBackend.ts` 要实现的接口**（`cli/src/agent/types.ts`）：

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

**`AgentMessage` 类型**（通用，与后端协议无关）：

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

只要把自家 agent 的私有协议转成 `AgentMessage` 流出来就行，**hub 和 web 完全不动**——它们只认通用类型。

---

## 7. 总结

- ✓ 本质是包装器，没改 Claude / Codex / Gemini
- ✓ 加了 session 持久化、web 远程控制、权限弹窗、调度、跨设备同步、todo/team 旁路
- ✓ 任何有 stdio / socket / HTTP IPC 的 agent 都能包
- ✓ npm 不 npm 无关
- ✓ ACP 是为这种场景标准化的协议，HAPI 已原生支持
- ✓ 加新 agent 只需写 backend + 注册，hub/web 不动
