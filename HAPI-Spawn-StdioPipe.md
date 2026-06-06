# HAPI 启动 Agent 时的 `spawn` 与 `stdio: 'pipe'` JSON 流详解

> 源码：`参考项目/hapi/cli/src/claude/sdk/{query.ts, stream.ts}`
> 主题：HAPI CLI 怎么 `spawn` Claude 子进程、怎么通过 stdio JSONL 流拿消息。

---

## 0. 一句话总结

`spawn` + `stdio:['pipe','pipe','pipe']` = **Node 启个子进程、3 根管道接 stdio**。Claude 进程按 `--output-format=stream-json` 一行一 JSON 往 stdout 写；CLI 用 `readline` 按行读、`JSON.parse`、入异步队列、上游 `for await` 消费。

---

## 1. `spawn` 是什么

`spawn` 是 Node.js `child_process` 模块的函数——**启动一个子进程并把它的 3 个标准流（stdin / stdout / stderr）接到 Node 的可读/可写 stream 上**。

类比：相当于在终端里敲一行命令，但**不阻塞当前进程**、**不通过 shell 解析**、**3 个流由你直接读写**。

```ts
import { spawn } from 'node:child_process'
const child = spawn('claude', ['-p', '--output-format=stream-json'], {
    cwd, env, stdio: ['pipe', 'pipe', 'pipe'], shell: false
})
```

返回 `ChildProcessWithoutNullStreams`，含：

- `child.stdin`（`Writable`）：往子进程标准输入写
- `child.stdout`（`Readable`）：从子进程标准输出读
- `child.stderr`（`Readable`）：从子进程标准错误读
- `child.on('close' | 'exit' | 'error', ...)`：生命周期事件

---

## 2. `stdio: ['pipe','pipe','pipe']` 是什么

`stdio` 配置数组**逐位**对应 `[stdin, stdout, stderr]`：

| 值 | 含义 |
|----|------|
| `'pipe'` | 创建一根管道，连到 Node 端 `child.stdin` / `stdout` / `stderr` |
| `'inherit'` | 继承父进程（直接打到终端，调试用） |
| `'ignore'` | 关闭该流（子进程写入会丢） |
| `'ipc'` | 多开一道 IPC 通道，可 `child.send()` |

`['pipe','pipe','pipe']` = 3 根管道全开 = CLI 能完整读写子进程的输入输出。

```mermaid
flowchart LR
    subgraph Node["Node 父进程 (hapi CLI)"]
        A[child.stdin<br/>Writable]
        B[child.stdout<br/>Readable]
        C[child.stderr<br/>Readable]
    end
    P1([pipe])
    P2([pipe])
    P3([pipe])
    subgraph Sub["claude 子进程"]
        S0[stdin]
        S1[stdout]
        S2[stderr]
    end
    A --- P1 --- S0
    B --- P2 --- S1
    C --- P3 --- S2
```

**关键洞察**：Claude Code 设计成「可流式对话」——它的 stdout 不打印给人看的 status 文字，而是按 `--output-format=stream-json` 协议**一行一个 JSON 对象**往外出。CLI 用 `readline` 按行读、`JSON.parse`、解析事件。

---

## 3. 完整链路概览

`cli/src/claude/sdk/query.ts:384-394` spawn 子进程：

```ts
const child = spawn(spawnCommand, spawnArgs, {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    signal: config.options?.abort,
    env: spawnEnv,
    shell: false,
    windowsHide: process.platform === 'win32'
}) as ChildProcessWithoutNullStreams
```

`query.ts:445` 创建 `Query` 实例并立刻启动读循环：

```ts
const query = new Query(childStdin, child.stdout, processExitPromise, canCallTool)
```

构造函数 `query.ts:51-55` 调 `readMessages()`：

```ts
constructor(childStdin, childStdout, processExitPromise, canCallTool) {
    this.childStdin = childStdin
    this.childStdout = childStdout
    this.canCallTool = canCallTool
    this.readMessages()        // 后台生产端：readline → JSON.parse → enqueue
    this.sdkMessages = this.readSdkMessages()  // 前台消费端：async generator 透出
}
```

```mermaid
flowchart TD
    SP[spawn claude 子进程<br/>stdio: pipe,pipe,pipe]
    R[child.stdout<br/>Readable]
    RL[readline<br/>逐行迭代器]
    JP{JSON.parse}
    CR1{type == control_response?}
    CR2{type == control_request?}
    CC{type == control_cancel_request?}
    EN[Stream.enqueue<br/>异步队列]
    IT[for await SDKMessage<br/>async generator]
    H[handler 派发]
    CB[can_use_tool 处理]

    SP --> R --> RL --> JP
    JP -->|成功| CR1
    JP -->|失败| DBG[logger.debug]
    CR1 -->|是| ACK[pendingControlResponses.get handler]
    CR1 -->|否| CR2
    CR2 -->|是| CB
    CR2 -->|否| CC
    CC -->|是| ABR[abort controller]
    CC -->|否| EN
    ACK --> IT
    CB --> IT
    ABR --> IT
    EN --> IT --> H
```

---

## 4. 异步队列桥（Stream 类）

`Stream<T>`（`cli/src/claude/sdk/stream.ts`）是个**生产-消费解耦的 async-iterator 队列**：

```mermaid
classDiagram
    class Stream~T~ {
        -queue: T[]
        -readResolve?: (value) => void
        -readReject?: (error) => void
        -isDone: boolean
        -terminalError?: Error
        +enqueue(value: T): void
        +next(): Promise~IteratorResult~T~~
        +done(): void
        +error(err: Error): void
        +return(): Promise~IteratorResult~T~~
    }
```

```ts
export class Stream<T> {
    private queue: T[] = []
    private readResolve?: (value) => void
    private readReject?: (error) => void
    private isDone = false
    private terminalError?: Error

    enqueue(value: T): void {
        if (this.isDone || this.terminalError) return
        if (this.readResolve) {
            // 消费者在等 → 直接 resolve 推过去
            const resolve = this.readResolve
            this.readResolve = undefined
            resolve({ done: false, value })
        } else {
            // 消费者没在等 → push 到 queue
            this.queue.push(value)
        }
    }

    async next(): Promise<IteratorResult<T>> {
        if (this.terminalError) return Promise.reject(this.terminalError)
        if (this.queue.length > 0) {
            return Promise.resolve({ done: false, value: this.queue.shift()! })
        }
        if (this.isDone) return Promise.resolve({ done: true, value: undefined })
        // 阻塞等
        return new Promise((resolve, reject) => {
            this.readResolve = resolve
            this.readReject = reject
        })
    }
}
```

```mermaid
sequenceDiagram
    autonumber
    participant P as 生产端<br/>readMessages
    participant Q as Stream.queue
    participant C as 消费端<br/>for await

    C->>Q: next() (queue 空且未 done)
    Note over Q: readResolve = resolve<br/>Promise pending
    P->>Q: enqueue(msg)
    Note over Q: 有 readResolve<br/>→ resolve(msg)
    Q-->>C: {done:false, value:msg}
    C->>C: 处理 msg
    C->>Q: next() (queue 空)
    Note over Q: readResolve = resolve<br/>Promise pending
    P->>Q: enqueue(msg2)
    Q-->>C: {done:false, value:msg2}
    P->>Q: done()
    Note over Q: resolve({done:true})
    Q-->>C: {done:true, value:undefined}
```

经典 **async-iterator 桥**：

- 生产者（`enqueue`）和消费者（`next`）**速度解耦**
- 生产者快消费者慢 → `queue` 缓冲
- 生产者慢消费者快 → 消费者阻塞在 Promise，等 `enqueue` 时立刻 resolve

---

## 5. 生产端：readline 逐行读 → JSON.parse → 派发

`query.ts:105-157` `readMessages()`：

```ts
const rl = createInterface({ input: this.childStdout })

for await (const line of rl) {
    if (this.promptFailure) break
    if (line.trim()) {
        try {
            const message = JSON.parse(line) as SDKMessage | SDKControlResponse

            // 优先看是不是控制协议
            if (message.type === 'control_response') {
                const handler = this.pendingControlResponses.get(message.response.request_id)
                if (handler) handler(message.response)
                continue
            }
            if (message.type === 'control_request') {
                await this.handleControlRequest(message)  // can_use_tool 权限
                continue
            }
            if (message.type === 'control_cancel_request') {
                this.handleControlCancelRequest(message)
                continue
            }

            // 普通 SDKMessage 入队
            this.inputStream.enqueue(message)
        } catch (e) {
            logger.debug(line)  // 解析失败行不抛
        }
    }
}
// 子进程退出
if (!hadError && !this.inputStream.hasTerminalError) {
    this.inputStream.done()
}
```

```mermaid
flowchart TD
    L[readline 一行] --> T{line.trim?}
    T -->|空| L
    T -->|非空| P[JSON.parse]
    P -->|异常| D[logger.debug 记录]
    P -->|成功| TY{type 字段}
    TY -->|control_response| H1[pendingControlResponses.get req_id<br/>handler(response)]
    TY -->|control_request| H2[handleControlRequest<br/>can_use_tool]
    TY -->|control_cancel_request| H3[handleControlCancelRequest<br/>abort controller]
    TY -->|其它 SDKMessage| EQ[Stream.enqueue]
    H1 --> L
    H2 --> L
    H3 --> L
    EQ --> L
    D --> L
```

派发优先级：**控制协议优先于普通消息**。`control_*` 类型不入异步队列——它们是双向 RPC 的请求/响应，不应被 SDKMessage 消费者看到。

---

## 6. 消费端：async generator 透出

`query.ts:162-166` `readSdkMessages()`：

```ts
private async *readSdkMessages(): AsyncIterableIterator<SDKMessage> {
    for await (const message of this.inputStream) {
        yield message
    }
}
```

`Query` 自身实现 `AsyncIterableIterator<SDKMessage>`（`query.ts:80-100`），让消费方可以：

```ts
for await (const message of query) {
    // 处理 SDKMessage
}
```

```mermaid
classDiagram
    class Query {
        -pendingControlResponses: Map~string,Handler~
        -cancelControllers: Map~string,AbortController~
        -sdkMessages: AsyncIterableIterator~SDKMessage~
        -inputStream: Stream~SDKMessage~
        -canCallTool?: CanCallToolCallback
        -promptFailure: Error | null
        +next(): Promise~IteratorResult~SDKMessage~~
        +interrupt(): Promise~void~
        -readMessages(): Promise~void~
        -readSdkMessages(): AsyncIterableIterator~SDKMessage~
        -handleControlRequest(req): Promise~void~
        -handleControlCancelRequest(req): void
        -processControlRequest(req, signal): Promise~PermissionResult~
    }
```

---

## 7. 反向通道：stdin 写控制协议

权限请求走反向通道。`query.ts:209-248` `handleControlRequest`：

```ts
async handleControlRequest(request) {
    if (request.request.subtype === 'can_use_tool') {
        const response = await this.canCallTool(
            request.request.tool_name,
            request.request.input,
            { signal }
        )
        this.childStdin.write(JSON.stringify({
            type: 'control_response',
            response: {
                subtype: 'success',
                request_id: request.request.request_id,
                response
            }
        }) + '\n')
    }
}
```

`canCallTool` 回调通向 `BasePermissionHandler` → 自动 allow / 弹 UI 问用户 → 拿到 decision → 写回 stdin 一行 JSON。

```mermaid
sequenceDiagram
    autonumber
    participant C as claude 子进程
    participant Q as Query.handleControlRequest
    participant P as BasePermissionHandler
    participant U as 用户 (web/local)
    participant A as agentState.requests
    participant S as ApiSessionClient

    C->>Q: stdout {type:"control_request",<br/>request_id,subtype:"can_use_tool",<br/>tool_name,input}
    Q->>P: canCallTool(name, input, signal)
    P->>P: 自动 allow?
    alt bypassPermissions 模式
        P-->>Q: {behavior:"allow"}
    else 需要决策
        P->>S: updateAgentState(requests[id])
        S->>A: socket emit update-state
        A-->>U: SSE → 弹权限弹窗
        U->>A: approve/deny
        A-->>S: socket emit update-state (completedRequests)
        S-->>P: 收到 decision
    end
    Q->>C: stdin {type:"control_response",<br/>response:{subtype:"success",<br/>request_id,response}}
```

---

## 8. 端到端一次对话的具体例子

假设用户问 Claude：「解释下 React Hooks」，整个数据流：

### 8.1 启动

```bash
hapi claude --model sonnet
```

CLI 主流程：

```
claude.ts
  → runClaude(options)
    → bootstrapSession      # hub 准备 session row
    → startHappyServer      # 本地 MCP server
    → startHookServer       # HTTP 端口收 PreToolUse 等
    → claudeRemoteLauncher
      → claudeRemote({prompt: streamMessages, options: {...}})
        → query({prompt, options})
          → spawn('claude', args, {stdio:['pipe','pipe','pipe']})
```

### 8.2 spawn

实际命令（简化）：

```bash
claude --output-format stream-json --verbose \
       --model sonnet --input-format stream-json \
       --permission-mode default \
       --settings ~/.hapi/hooks/settings.json
```

子进程启动，监听 stdin。

### 8.3 写第一条用户消息

```ts
childStdin.write(JSON.stringify({
    type: 'user',
    message: { role: 'user', content: '解释下 React Hooks' }
}) + '\n')
```

Claude 进程读到这一行，调用 Anthropic API，**开始 stream 回事件**。

### 8.4 收流

Claude 进程逐行向 stdout 写：

```jsonl
{"type":"system","subtype":"init","cwd":"/Users/x/proj","session_id":"abc123","tools":[...],"model":"claude-sonnet-..."}
{"type":"assistant","message":{"id":"msg_01","role":"assistant","content":[{"type":"text","text":"React Hooks 是"}],"stop_reason":null},"parent_tool_use_id":null}
{"type":"assistant","message":{"id":"msg_01","role":"assistant","content":[{"type":"text","text":"React Hooks 是 React 16.8 引入的..."}],"stop_reason":"end_turn"},"parent_tool_use_id":null}
{"type":"result","subtype":"success","is_error":false,"duration_ms":1234,"result":"React Hooks 是 React 16.8 引入的..."}
```

`readMessages()` 在 `for await (const line of rl)` 里逐行收到，每行 `JSON.parse`：

| 行 | `type` | 派发 |
|----|--------|------|
| `system` | 普通 SDKMessage | `inputStream.enqueue` |
| `assistant` (1) | 普通 SDKMessage | `inputStream.enqueue` |
| `assistant` (2) | 普通 SDKMessage | `inputStream.enqueue` |
| `result` | 普通 SDKMessage | `inputStream.enqueue` |

消费端（`claudeRemote.ts`）逐条处理：

```ts
for await (const m of query) {
    if (m.type === 'system')    { onSessionFound(m.session_id) }   // 记 session_file
    else if (m.type === 'assistant') { convert(m) → sendMessage(m) → socket.io → hub }
    else if (m.type === 'result') { onReady(true); scheduleNextMessage() }
}
```

`sendMessage` 实际就是 `ApiSessionClient.sendClaudeSessionMessage(body)`，把 `assistant` 块包成 `{role:'agent', content:{type:'output', data:body}}` 推给 hub。

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant CLI as hapi CLI
    participant SP as claude 子进程
    participant SS as ApiSessionClient
    participant HUB as hub
    participant WEB as Web PWA

    U->>CLI: hapi claude --model sonnet
    CLI->>SP: spawn(claude, [--output-format,stream-json,...],<br/>stdio:[pipe,pipe,pipe])
    CLI->>HUB: POST /cli/sessions (bootstrapSession)
    HUB-->>CLI: {sessionId, machineId}
    CLI->>WEB: (异步) SSE 推送 session-updated

    U->>WEB: 在 web 输入 "解释下 React Hooks"
    WEB->>HUB: POST /api/sessions/:id/messages
    HUB->>HUB: addMessage(content)
    HUB->>CLI: socket.emit('update',{t:'new-message'})
    CLI->>CLI: handleIncomingMessage → enqueueUserMessage
    CLI->>SP: stdin write {type:'user',message:'...'}+'\n'

    SP->>SP: 调 Anthropic API
    SP-->>CLI: stdout line: {type:'system',subtype:'init'}
    CLI->>CLI: parse → enqueue
    SP-->>CLI: stdout line: {type:'assistant',message:{...}}
    CLI->>CLI: parse → enqueue
    CLI->>CLI: for await → handler assistant
    CLI->>SS: sendClaudeSessionMessage(body)
    SS->>HUB: socket.emit('message',{sid,message:{role:'agent',content:{type:'output',data:body}}})
    HUB->>HUB: addMessage
    HUB->>WEB: SSE broadcast {type:'message-received'}

    SP-->>CLI: stdout line: {type:'result'}
    CLI->>CLI: onReady(true) + scheduleNextMessage()
    Note over CLI: 下一轮循环：等 messageQueue
```

### 8.5 用户响应 / 取消

CLI 一直等 `result`（轮次结束）→ 拉下一条 `messageQueue` 里的用户消息 → 写 stdin → 循环。

用户中途 cancel → CLI 写一行：

```jsonl
{"type":"control_request","request_id":"xyz","request":{"subtype":"interrupt"}}
```

### 8.6 权限请求（如果有 tool 调）

```mermaid
sequenceDiagram
    autonumber
    participant SP as claude
    participant CLI as Query.handleControlRequest
    participant PH as BasePermissionHandler
    participant HUB as hub
    participant WEB as Web PWA
    participant U as 用户

    SP-->>CLI: {type:'control_request',<br/>subtype:'can_use_tool',<br/>tool_name:'Bash',input:{command:'ls'}}
    CLI->>PH: canCallTool('Bash',{command:'ls'},{signal})
    PH->>PH: bypassPermissions 模式?
    alt 自动 allow
        PH-->>CLI: {behavior:'allow'}
    else 需要确认
        PH->>HUB: socket update-state {requests:{id:{tool:'Bash',...}}}
        HUB-->>WEB: SSE session-updated
        WEB->>U: 弹权限弹窗
        U->>WEB: click allow
        WEB->>HUB: POST /api/sessions/:id/permissions/:id
        HUB->>CLI: RPC Permission
        CLI->>PH: resolvePendingRequest(id, decision)
        PH-->>CLI: {behavior:'allow'} 或 {behavior:'deny',message}
    end
    CLI->>SP: stdin {type:'control_response',<br/>response:{subtype:'success',<br/>request_id,response:{behavior:'allow'}}}
    SP->>SP: 继续执行 tool
```

### 8.7 进程退出

`claude` 子进程 `exit` → `child.on('close', code)` 触发 → `processExitPromise` resolve → `readMessages` 退出循环 → `inputStream.done()` → 消费端 `for await` 自然结束 → 进入下一轮（拉下一条消息或终止）。

```mermaid
stateDiagram-v2
    [*] --> Constructing: new Query(...)
    Constructing --> Streaming: readMessages 启动 + readSdkMessages 启动
    Streaming --> Streaming: for await SDKMessage<br/>+ control_request/response 处理
    Streaming --> Cleaning: child.on('close', 0) 触发
    Streaming --> Cleaning: child.on('error') 触发
    Streaming --> Cleaning: AbortController.abort()
    Cleaning --> [*]: cleanup() → killProcess + stream destroy
    note right of Cleaning
        cleanup() 幂等（cleanupPromise 防重入）
        killProcessByChildProcess:
          SIGTERM → 5s → SIGKILL
    end note
```

---

## 9. 为什么用 stdio JSON 流而不是别的

```mermaid
flowchart LR
    subgraph Options["备选通道对比"]
        H[Hook 事件]
        F[读 transcript 文件]
        I[拦截 SDK 内部 API]
        P[HTTP 轮询]
        S[stdio JSONL 流]
    end
    H -->|缺| Hx[丢 assistant text 增量<br/>丢 thinking 块<br/>丢 tool_result]
    F -->|慢| Fx[延迟 + IO 抖动<br/>实时性差]
    I -->|紧| Ix[耦合 SDK 源码<br/>升级即崩]
    P -->|贵| Px[长轮询浪费<br/>每次鉴权]
    S -->|优| Sx[全量 + 实时<br/>单向 + 简单]
```

`spawn` + `pipe` + `readline` + `JSON.parse` = **最朴素也最可靠**的 IPC。Claude SDK 官方选择这个契约。

---

## 10. 错误与清理

`query.ts:421-432` cleanup 逻辑：

```ts
const cleanup = () => {
    await killProcessByChildProcess(child)  // SIGTERM → 5s → SIGKILL
    child.stdin.destroy()
    child.stdout.destroy()
    child.stderr.destroy()
}
```

```mermaid
flowchart TD
    TR[trigger: abort / close / exit / error] --> CL[cleanup]
    CL --> KP[killProcessByChildProcess]
    KP -->|先| ST[SIGTERM]
    ST -->|5s 未退| SK[SIGKILL]
    KP --> DE[stream destroy<br/>stdin + stdout + stderr]
    DE --> RM[removeListener 清理]
    RM --> DEL[CLAUDE_SDK_MCP_SERVERS env 清理]
    DEL --> MCP[cleanupMcpConfig]
    CL -.->|幂等| CL2[cleanupPromise 防重入]
```

Abort 通路：

- `AbortController.signal` 传给 `spawn` 选项 → 主进程 abort 自动转发到子进程
- `child.on('error', ...)` / `child.on('close', code)` → `rejectExit` 或 `resolveExit`
- `query.setError(err)` → `inputStream.error(err)` → 消费端 `next()` reject

---

## 11. 简化时序总览

```mermaid
sequenceDiagram
    autonumber
    participant CLI as hapi CLI
    participant SP as claude 子进程
    participant HUB as hub
    participant WEB as Web PWA

    CLI->>SP: spawn(stdio:[pipe,pipe,pipe])
    Note over SP: 启动

    CLI->>SP: stdin {type:'user',message:'...'}
    Note over SP: 调 Anthropic API

    SP-->>CLI: stdout {type:'system',subtype:'init'}
    SP-->>CLI: stdout {type:'assistant',...}
    SP-->>CLI: stdout {type:'assistant',...}
    SP-->>CLI: stdout {type:'result',...}

    Note over CLI: JSON.parse → Stream.enqueue<br/>→ for await SDKMessage<br/>→ handler
    CLI->>HUB: socket.emit('message', {role:'agent',content:{type:'output',data:body}})

    HUB->>HUB: addMessage
    HUB->>WEB: SSE broadcast {type:'message-received'}

    SP-->>CLI: close event
    Note over CLI: processExitPromise resolve<br/>Stream.done()
```

5 步。简单到令人感动。

---

## 12. 关键文件清单

| 文件 | 职责 |
|------|------|
| `cli/src/claude/sdk/query.ts` | `spawn` + 双向 JSON 协议 + 控制通道 |
| `cli/src/claude/sdk/stream.ts` | 异步队列桥（生产-消费解耦） |
| `cli/src/claude/sdk/types.ts` | `SDKMessage` / `SDKControlRequest` / `PermissionResult` 类型 |
| `cli/src/claude/claudeRemote.ts` | 消费 `query`，派发 SDKMessage |
| `cli/src/claude/utils/sdkToLogConverter.ts` | JSONL → 内部消息 + 父子链 |
| `cli/src/claude/utils/permissionHandler.ts` | `BasePermissionHandler.handleToolCall` |
| `cli/src/utils/process.ts` | `killProcessByChildProcess`（SIGTERM→SIGKILL） |
| `cli/src/utils/shellEscape.ts` | Windows shell arg 转义 |
