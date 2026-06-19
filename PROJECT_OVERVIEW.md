# evcod 项目完整介绍

> 本文档面向第一次接触本仓库的工程师 / 协作者，完整介绍 **evcod** 的定位、架构、模块职责、数据模型、接口协议、运行与测试方式。
>
> 更新时间：2026-06-20

---

## 1. 项目定位

**evcod** 是一个**本地优先（local-first）的远程终端 / 编码助手工具**。核心思路：在你的本机（或局域网内某台机器）常驻一个内核服务，浏览器作为客户端连接它，从而获得一套"随处可访问"的远程开发工作台——远程终端、项目 / 文件 / Git 管理、主机监控仪表盘，以及把外部 AI 编码 Agent（Claude、Codex、Gemini 等）的对话镜像进网页聊天。

设计上把能力拆成三个独立产品面 / 模块：

| 模块 | 目录 | 语言 / 运行时 | 角色 |
|------|------|---------------|------|
| **core** | `evcod/core/` | Go 1.26（`evcod-core` 二进制） | 常驻内核服务：鉴权、项目、文件、Git、工作区 / worktree、终端（PTY）、会话、Agent 会话、主机指标、本地状态持久化。同时提供 REST + WebSocket，并可托管已构建的 WebUI。 |
| **webui** | `evcod/webui/` | React 19 + Vite 6 + TypeScript（`evcod-webui`） | 浏览器客户端：连接一个或多个 core，提供终端、文件 / Git 面板、主机仪表盘、聊天。 |
| **warp** | `evcod_warp/` | Node.js ≥22（ESM，CLI `evcod-warp`） | Agent 桥：把外部 AI Agent（`claude` / `codex` / `gemini` / `qwen` / `opencode`，以及测试用 `fake`）接入运行中的 core，把它们的对话镜像到网页聊天。 |

此外还有大量中文设计 / 评审文档（见第 9 节）。当前架构参考了 MUXY 的远程终端 / 工作区思路，并在 Web UI 上实现了类似桌面工具的多栏工作台布局。

---

## 2. 仓库总览

```text
evcod_all/
├── CLAUDE.md                 # 给 Claude Code 的项目指引（也适合人快速上手）
├── Chat 对齐文档.md           # 聊天 / 会话对齐设计文档
├── chat_diff/                # 聊天相关 diff / 对齐记录
├── 审查报告/                  # 评审报告（中文）
├── 其他/                      # 杂项文档
├── start-evcod.bat           # Windows 启动入口
└── evcod/
    ├── README.md
    ├── dev.command           # macOS 一键开发环境（构建 core + 起 core/webui）
    ├── start.bat / start-dev.bat
    ├── core/                 # Go 内核服务
    │   ├── cmd/evcod-core/   # main 入口（serve / key print / key rotate）
    │   └── internal/
    │       ├── app/          # App.New 装配、Serve 生命周期
    │       ├── config/       # 配置（环境变量 + flag）
    │       ├── api/          # HTTP/WS 路由（单一 ServeMux）
    │       ├── services/     # 业务服务层
    │       ├── store/        # 单 JSON 文件持久化
    │       ├── domain/       # 领域模型（纯数据结构）
    │       ├── events/       # 进程内事件 hub（pub/sub）
    │       └── platform/     # 平台抽象（common / mac / win）
    ├── webui/                # React 浏览器客户端
    │   ├── src/              # 应用源码
    │   └── tests/            # Playwright 驱动的浏览器 E2E（独立 node 脚本）
    ├── docs/                 # API 契约 + 中文项目文档
    │   └── api/              # rpc-protocol.md / overview.md / openapi.json 等
    ├── scripts/
    ├── test_scripts/         # run_full_tests.sh（CI 等价物）+ 各类 .mjs
    └── gomoku-game/          # 示例 / 演示项目
└── evcod_warp/
    ├── bin/evcod-warp.js     # CLI 入口
    ├── src/
    │   ├── cli.js            # 按 agent 类型路由
    │   ├── core-bridge.js    # 连接 core（REST + WS）
    │   ├── native-agent.js   # 原生 Agent 在终端 pane 内运行并镜像
    │   ├── opencode-*.js     # opencode 专用 server / tui
    │   ├── session-controller.js  # 旧式 readline 方案（仅 fake）
    │   ├── normalizer.js     # 输出归一化
    │   ├── registry.js / types.js / tool-detail.js
    │   ├── backends/         # claude.js / codex.js / opencode.js / fake.js
    │   └── transports/       # jsonl.js / jsonrpc.js / factory.js
    └── test/                 # node --test 单元测试
```

---

## 3. Core 服务（Go）

### 3.1 分层架构

依赖**自外向内单向流动**：

```
cmd/evcod-core/main.go
   → internal/app          (装配 + 生命周期)
   → internal/api          (HTTP/WS 路由)
   → internal/services     (业务逻辑)
   → internal/store        (持久化)
   + internal/platform     (平台抽象)
   + internal/events       (事件 hub)
```

### 3.2 启动与装配（`app.New` / `Serve`）

- `app.New`：创建平台 `Runtime` → 打开 store（默认状态路径来自 runtime）→ 创建 events hub → 构造 `services.Services`（聚合 `Keys`、`Projects`、`Files`、`Git`、`Terminal`、`Chat`、`Agent`、`Host`、`Workspace`）。
- `Serve`：
  1. 确保存在 API key（首次启动自动创建默认 key）；
  2. 把 `EVCOD_CORE_URL` / `EVCOD_API_KEY` 写入进程环境变量——**这样同机运行的 warp / agent 能自动发现 core**；
  3. 启动主机指标采集循环（`Host.Start`）；
  4. 启动定时聊天队列（`Chat.StartScheduledQueue`）；
  5. 起 HTTP server（带 10s ReadHeaderTimeout），监听 ctx 取消优雅关闭。

入口命令（`main.go`）：
- `serve`（默认）——启动服务；
- `key print`——打印 / 创建默认 API key；
- `key rotate`——吊销所有 key 并新建一个。

### 3.3 Store —— 单 JSON 文件持久化（重点）

`internal/store/store.go`：**整个持久化就是一个 JSON 文件，全量加载进内存，由 `sync.RWMutex` 保护**。尽管 config 里有 `--db` flag，但**并没有 SQL 数据库**。

- `state` 结构体即完整 schema；每一类实体（projects、worktrees、conversations、messages、agent sessions/turns、timeline events、terminal panes、host metrics、audit logs、device tokens……）都是其中的列表。
- 任何变更都会**重写整个文件**。
- ⚠️ 由此带来的工程约束：注意性能（全量序列化）与并发（全局锁）；大量小写入要谨慎。

### 3.4 API 路由（`internal/api/router.go`）

单一 `http.ServeMux`，`ServeHTTP` 处理顺序：

1. 施加 CORS；
2. 对非 `/api`、非 `/ws` 的 GET，可选地托管已构建的 WebUI（`serveWebUI`，带路径穿越防护）；
3. 对每个 `/api`、`/ws` 请求做 **bearer token 鉴权**（浏览器 WebSocket 用 `?token=`），并检查 scope，再分发。

两个 WebSocket 端点：
- `/ws/rpc` —— 客户端 RPC（WebUI ↔ core）；
- `/ws/relay` —— Agent / relay（warp ↔ core）。

**主要 REST 端点**（按域分组）：

| 域 | 端点 |
|----|------|
| 系统 / 设置 | `/api/system`、`/api/settings/runtime` |
| 主机监控 | `/api/host/overview`、`/host/performance`、`/host/history`、`/host/interfaces`、`/host/processes`、`/host/ports`、`/host/files/list` |
| 审计 | `/api/audit/logs` |
| 设备令牌 | `/api/tokens`、`/api/tokens/{id}` |
| 项目 | `/api/projects`、`/api/projects/{id}` |
| Worktree | `/api/worktrees`、`/worktrees/refresh`、`/worktrees/{id}` |
| 工作区 Tab | `/api/workspace/tabs`、`/workspace/tabs/{id}` |
| 文件 | `/api/files/list`、`read`、`write`、`search`、`browse-directories`、`create`、`mkdir`、`rename`、`delete` |
| Git | `/api/git/status`、`diff`、`diff-content`、`log`、`branches`、`checkout`、`branch`、`stage`、`unstage`、`discard`、`commit`、`pull`、`push`、`stash`、`stash/apply` |
| 终端 | `/api/terminal/panes`、`/terminal/panes/{id}` |
| Agent | `/api/agent/catalog`、`history`、`history/import`、`launch`、`sessions`、`sessions/{id}` |
| 会话 | `/api/conversations`、`/conversations/{id}` |

> REST 与 WS RPC 是同一套服务的**两个并行表面**；新增能力时两边都要保持同步，并更新 `evcod/docs/api/` 与 `openapi.json`。

### 3.5 平台抽象（`internal/platform`）

`NewRuntime()` 工厂选择实现：
- `common/` —— 跨平台默认；
- `mac/` —— macOS 特定（PTY、默认状态路径、主机指标）；
- `win/` —— Windows 特定。

OS 相关行为应放进这里，**不要写进 services**。

### 3.6 事件 hub（`internal/events/hub.go`）

进程内 pub/sub。services 发布事件（终端输出、聊天 / timeline 更新、主机指标），WS 层把事件扇出给订阅者。

### 3.7 服务层（`internal/services`）

`Services` 聚合结构（`services.go`）持有所有子服务：

- **KeyService** —— API key 生命周期、设备令牌（创建 / 吊销 / scope 归一化）、token 鉴权。
- **ProjectService** —— 项目增删查。
- **FileService** —— 文件列举 / 读写 / 搜索 / 重命名 / 删除、目录浏览。
- **GitService** —— status / diff / log / branch / stage / commit / pull / push / stash 等。
- **TerminalService** —— PTY 终端 pane（用 `github.com/aymanbagabas/go-pty`），快照 / 输入 / resize / 关闭。
- **ChatService** —— 会话、消息、timeline 事件、定时消息队列。
- **AgentService** —— Agent 会话、turn、锁（lockOwner/lockVersion）、provider session 关联。
- **WorkspaceService** —— worktree、工作区 tab。
- **HostService** —— 主机概览、性能采样、历史指标（分桶保留）、进程 / 端口 / 接口、主机文件浏览。
- **agent_catalog.go** —— **服务端探测** agent 二进制与配置（支持 `EVCOD_CLAUDE_BIN` / `EVCOD_CLAUDE_MODEL` 等 env 覆盖），算出 WebUI 展示的 Agent 目录。

---

## 4. WS RPC 协议

JSON 信封，`type: request | response | event`，灵感来自 muxy。方法表见 `evcod/docs/api/rpc-protocol.md`，代表性方法：

- 终端：`terminal.create` / `terminal.list` / `terminal.input` / `terminal.resize` / `terminal.snapshot` / `terminal.close`
- 会话：`conversation.create` / `conversation.list` / `conversation.send`
- 项目：`project.list`
- 消息 / turn 流：`message.stream`、`turn.completed`
- 工具调用：`tool.call` / `tool.result`、`confirmation.requested`

---

## 5. 领域模型（`internal/domain/models.go`）

纯数据结构（JSON 标签），核心实体：

- **Project / Worktree / WorkspaceTab** —— 项目、Git worktree、工作区标签页（kind / title / pinned / color）。
- **TerminalPane** —— 终端 pane（cwd / rows / cols / status）。
- **Conversation / ChatMessage** —— 会话与消息（role / kind / content / seq / turnId / source / status / payload）。
- **AgentTurn** —— Agent 一次回合的完整状态机时间戳（requested / consumed / accepted / invoked / completed / failed / cancelled）+ attemptId / consumerId / providerSessionId。
- **TimelineEvent** —— 带 seq + epoch 的时间线事件。
- **PermissionRequest** —— 工具调用授权请求（toolName / action / resources / risk / choices / status）。
- **QueuedMessage** —— 定时 / 排队消息。
- **AuditLogEntry** —— 审计日志（action / category / actor / remoteAddr / outcome / metadata）。
- **DeviceToken / TokenAuth** —— 设备令牌与鉴权结果（scopes / revoked / tokenHash）。
- **AgentSession / AgentModel / AgentCatalogEntry / AgentHistoryItem** —— Agent 会话、模型、目录条目、历史导入项。
- **Host\*** —— 主机概览、资源用量、磁盘分区 / IO、网络 IO、性能样本、历史分桶、网卡、进程、端口、文件。
- **Git\*** —— 文件状态、status、branch、commit、stash。
- **FileEntry / DirectoryListing / Event** 等。

> 这些模型直接定义了 REST/WS 的 JSON 形状，是前后端契约的事实来源。

---

## 6. WebUI（React 19 + Vite 6 + TypeScript）

`evcod/webui/src/`：

- **入口 / 框架**：`main.tsx`、`App.tsx`、`styles.css`。
- **状态**：`store.ts`（zustand）、`types.ts`、`api.ts`（REST/WS 客户端）、`lib.ts`。
- **终端**：`TerminalView.tsx` + `@xterm/xterm`（含 fit / serialize addon）。
- **代码编辑**：`MonacoEditors.tsx`、`FileEditorWorkspace.tsx` + `monaco-editor`。
- **面板组件**（`components/`）：
  - `Sidebar.tsx`、`RightPanel.tsx`、`WorkspaceStrip.tsx`、`PaneTabs.tsx` —— 多栏工作台布局；
  - `FilesPanel.tsx`、`DirectoryPicker.tsx` —— 文件管理；
  - `GitPanel.tsx` —— Git 面板；
  - `HostWorkspace.tsx` —— 主机仪表盘；
  - `ConversationView.tsx` + `components/chat/` —— 聊天 / 对话；
  - `SettingsPage.tsx` —— 设置。
- **聊天流处理**（`src/chat/`）：`chatStreamAdapter.ts`、`streamTypes.ts`、`timelineRenderState.ts`、`toolDetail.ts` —— 把 core 的 timeline/message 事件渲染成聊天 UI（含工具调用详情）。
- **辅助**：`markdown.tsx`、`messageParts.ts`、`fileLinks.ts`、`feedback.tsx`。

依赖关键：`react@19`、`zustand@5`、`@xterm/xterm@5.5`、`monaco-editor@0.55`、`lucide-react`、`vite@6`。

---

## 7. Warp —— Agent 桥（Node.js）

把外部 AI Agent 接入 core，并把它们的对话镜像进网页聊天。

- **`CoreBridge`（`src/core-bridge.js`）**：REST 处理 conversations/messages，WS 接收事件。
- **`src/cli.js`**：按 agent 类型路由：
  - **原生 agents**（`claude` / `codex` / `gemini` / `qwen` / `opencode`）：在 core 的终端 pane 内运行其**真实 TUI**，并把输出镜像到网页聊天（`native-agent.js`、`opencode-tui.js`）；
  - 只有 **`fake`** 走旧式 readline `SessionController` 方案（测试夹具）。
- **`src/backends/`**：各 agent 后端（`claude.js`、`codex.js`、`opencode.js`、`fake.js`，由 `index.js` 注册）。
- **`src/transports/`**：传输层 —— `jsonl.js`（行分隔 JSON）、`jsonrpc.js`，由 `factory.js` 选择。
- **`normalizer.js`**：输出归一化；**`tool-detail.js`**：工具调用详情。
- CLI：`node evcod_warp/bin/evcod-warp.js --list` 列出可用后端。

> WebUI 展示的 Agent 目录由 core 端 `agent_catalog.go` 探测计算（不是 warp），warp 负责实际拉起并桥接。

---

## 8. 配置与鉴权

### 配置（`internal/config`）

| 项 | 环境变量 | flag | 默认 |
|----|----------|------|------|
| 绑定地址 | `EVCOD_BIND` | `--bind` | `127.0.0.1:4865` |
| 状态文件 | `EVCOD_DB` | `--db` | runtime 默认路径 |
| WebUI 目录 | `EVCOD_WEBUI_DIR` | `--webui-dir` | （不托管） |

Agent 相关 env 覆盖：`EVCOD_CLAUDE_BIN` / `EVCOD_CLAUDE_MODEL`（其余 agent 同理）。

> 注意：`dev.command` 中 core 跑 `:10065`、webui dev 跑 `:10066`，与上面的默认 `4865` 不同（开发脚本显式覆盖）。

### 鉴权

- 每个请求都需要 API key。
- REST / 非浏览器 WS：`Authorization: Bearer evcod_xxx`。
- 浏览器 WebSocket：`?token=evcod_xxx`。
- 首次启动自动创建默认 key；`key rotate` 吊销所有 key。
- 设备令牌支持 scope；审计日志记录访问。

---

## 9. 文档

- **`evcod/docs/api/`** —— API 契约（事实来源）：`overview.md`、`rpc-protocol.md`、`auth.md`、`conversation.md`、`files.md`、`terminal.md`、`workspace.md`、`errors.md`、`openapi.json`。
- **`evcod/docs/project-overview.zh-CN.md`** —— 中文项目状态文档。
- 仓库根：`Chat 对齐文档.md`、`chat_diff/`（聊天对齐）、`审查报告/`（评审报告）、`其他/`。
- 多数文档与不少代码注释是**中文**——编辑文档时请匹配周围语言。

---

## 10. 构建、运行与测试

### 一键开发环境（macOS）

```bash
evcod/dev.command          # 构建 core，起 core(:10065) + webui dev(:10066)，并打印 API key
```

### 完整测试 / 构建流水线（CI 等价物）

```bash
evcod/test_scripts/run_full_tests.sh              # gofmt + go test + 构建 + core API 烟测 + warp 测试 + webui 构建 + 浏览器 E2E
evcod/test_scripts/run_full_tests.sh --no-browser # 跳过 Playwright 浏览器流程
```

### Core（Go，模块路径 `evcod/core`，用 `go -C <dir>` 而非 cd）

```bash
go -C evcod/core build -o ../../.tmp/evcod-core ./cmd/evcod-core
go -C evcod/core test ./...
go -C evcod/core test ./internal/services -run TestAgentCatalog   # 单测
gofmt -w evcod/core                                # 提交前格式化（流水线强制）
go -C evcod/core run ./cmd/evcod-core key print    # 打印/创建默认 key
go -C evcod/core run ./cmd/evcod-core key rotate
go -C evcod/core run ./cmd/evcod-core serve        # 默认 127.0.0.1:4865
```

### WebUI（Node）

```bash
npm --prefix evcod/webui ci
npm --prefix evcod/webui run dev      # vite dev server
npm --prefix evcod/webui run build    # tsc -b && vite build
# 浏览器 E2E（Playwright 驱动的独立 node 脚本，需要在跑的 core + webui）：
EVCOD_CORE_URL=... EVCOD_WEB_URL=... npm --prefix evcod/webui run test:smoke
# 另有 test:full-flow / test:feature-flow / test:agent-pane / test:agent-all
```

### Warp（Node ≥22）

```bash
npm --prefix evcod_warp test                       # node --test，全部 test/*.test.js
node --test evcod_warp/test/normalizer.test.js     # 单测文件
node evcod_warp/bin/evcod-warp.js --list           # 列出可用 agent 后端
```

---

## 11. 关键约定与注意事项

1. **gofmt 强制**：提交 Go 前必须格式化（流水线会检查）。
2. **REST 与 WS RPC 双表面同步**：新增能力两边都要改，并更新 `docs/api/` + `openapi.json`。
3. **持久化是单 JSON 文件 + 全局锁**：警惕性能与并发，避免高频小写入。
4. **OS 特定逻辑放 `platform/`**，不要写进 services。
5. **浏览器 "tests" 不是单测框架**：`webui/tests/`、`test_scripts/*.mjs` 是 Playwright 驱动的独立 node 脚本，需要 live core + webui，以及 `EVCOD_CORE_URL` / `EVCOD_WEB_URL` / `EVCOD_API_KEY` 环境变量。
6. **Agent 目录由 core 探测**（`agent_catalog.go`），warp 负责拉起与桥接；二者职责不同。
7. **文档语言**：中文为主，编辑时匹配周围语言。

---

## 12. 一次完整的数据流（示意）

以"在网页里和 Claude 对话写代码"为例：

```
浏览器(WebUI)
  │  REST: 创建项目 / 选目录 / 打开 worktree
  │  WS /ws/rpc: conversation.create, conversation.send
  ▼
core (services.Chat / Agent)  ──写入──► store(JSON) ──发布──► events hub
  ▲                                                              │
  │  WS /ws/relay                                                │ 扇出事件
  │                                                              ▼
evcod-warp (CoreBridge)                                   浏览器实时收到
  │  在 core 的终端 pane 内运行真实 claude TUI            message.stream / timeline
  │  normalizer 归一化输出 → 镜像回 core → 网页聊天
  ▼
claude / codex / gemini ...（外部 AI Agent 二进制）
```

core 在 `Serve` 时把 `EVCOD_CORE_URL` / `EVCOD_API_KEY` 注入环境，所以同机的 warp 无需额外配置即可发现并连上 core。
