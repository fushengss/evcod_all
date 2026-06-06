# evcod 项目说明

本文档记录 `evcod` 当前项目状态，包括项目目标、技术架构、已完成能力、未完成能力、运行方式、测试方式和后续路线。

更新时间：2026-06-02（UI 美化 + 功能完善 + 测试验收 round）

## 1. 项目定位

`evcod` 是一个本地优先的远程终端辅助工具。它把能力拆成两个产品面：

- `core`：Go 编写的常驻本机或局域网内核心服务，负责鉴权、项目、文件、Git、工作区、终端、会话、消息、工具调用事件和本地状态持久化。
- `webui`：浏览器客户端，连接一个或多个 `core`，提供远程终端、项目管理、文件管理、Git 面板和对话界面。

当前 MVP 使用单一 Go core 工程：

- `core/internal/platform` 通过工厂模式选择底层平台实现。
- `core/internal/platform/common` 放跨平台默认实现。
- `core/internal/platform/mac` 放 macOS 适配。
- `core/internal/platform/win` 放 Windows 适配。
- Web UI 连接 core。
- 在网页端选择 core 端文件夹并添加项目。
- 在网页端打开远程终端，并正常显示终端内容。
- 使用 core 文件 API 进行文件创建、读取、写入。
- 使用 core Git API 完成 status、stage、commit 等操作。
- 保留项目、终端会话、对话和消息等历史数据。

当前实现参考了 MUXY 的远程终端/工作区思路，并在 Web UI 上实现了类似桌面工具的多栏工作台布局。

## 2. 仓库结构

```text
evcod/
  core/
    go.mod
    cmd/evcod-core/
    internal/
      api/
      app/
      config/
      domain/
      events/
      platform/
        common/
        mac/
        win/
      services/
      store/
  test_scripts/
    run_full_tests.sh
    core_api_smoke.mjs
  webui/
    package.json
    src/
      App.tsx
      api.ts
      store.ts
      styles.css
      types.ts
    tests/
      smoke.mjs
      full-flow.mjs
  docs/
    api/
      overview.md
      auth.md
      rpc-protocol.md
      terminal.md
      conversation.md
      files.md
      workspace.md
      errors.md
      openapi.json
    project-overview.zh-CN.md
```

## 3. 技术栈

### 3.1 Core

- 语言：Go
- HTTP/WebSocket：标准库 `net/http` + `gorilla/websocket`
- 架构：API / app / services / store / platform 分层
- 平台抽象：严格通过 `platform.Runtime` 接口和工厂注入，业务/API 层不直接区分 macOS / Windows
- 持久化：本地 JSON 状态文件
- CLI：`evcod-core serve`、`evcod-core key print`、`evcod-core key rotate`

### 3.2 Web UI

- React 19
- Vite 6
- TypeScript
- Zustand 本地状态
- xterm.js 终端渲染
- lucide-react 图标
- Playwright 用于浏览器流程测试

## 4. 运行方式

### 4.1 Core 默认运行

默认监听地址：

```text
127.0.0.1:4865
```

启动：

```bash
go -C core run ./cmd/evcod-core serve
```

指定端口和数据库：

```bash
go -C core run ./cmd/evcod-core --bind 127.0.0.1:10065 --db ../.tmp/evcod-e2e-state.json serve
```

当前开发/验收环境常用端口：

```text
Core:  http://127.0.0.1:10065
WebUI: http://127.0.0.1:10066
```

### 4.2 API key

所有 REST 和 WebSocket 请求都需要 API key。

REST 请求使用：

```http
Authorization: Bearer <api-key>
```

浏览器 WebSocket 使用：

```text
ws://127.0.0.1:4865/ws/rpc?token=<api-key>
```

CLI 支持：

```powershell
go -C core run ./cmd/evcod-core key print
go -C core run ./cmd/evcod-core key rotate
```

### 4.3 Web UI 运行

```powershell
cd webui
npm install
npm run dev -- --port 10066
```

浏览器中打开：

```text
http://127.0.0.1:10066
```

Web UI 中添加 core 连接时：

- Alias：任意名称，例如 `Local core`
- Endpoint：例如 `http://127.0.0.1:10065`
- API key：填写 core 当前有效 API key

## 5. Core 已完成功能

### 5.1 鉴权

已完成：

- REST 请求 Bearer token 鉴权。
- WebSocket 支持 query token 鉴权。
- 首次启动自动创建默认 API key。
- 支持打印当前 key。
- 支持轮换 key。
- 无 key 或错误 key 返回 `401 unauthorized`。

未完成：

- 设备级 token。
- 权限范围 scope。
- 二维码/配对码流程。
- IP allowlist。
- TLS/WSS 内置配置。
- 高危操作的细粒度确认策略。

### 5.2 SQLite 持久化

已完成的数据表：

- `api_keys`
- `approved_clients`
- `projects`
- `worktrees`
- `workspace_tabs`
- `terminal_sessions`
- `conversations`
- `messages`
- `tool_calls`
- `audit_logs`

已完成能力：

- 项目持久化。
- worktree 元数据持久化。
- workspace tab 元数据持久化。
- terminal session 元数据持久化。
- conversation 和 message 持久化。
- 文件写入、创建、删除、重命名等写操作写入审计日志。

未完成：

- 审计日志导出 API。
- 审计日志筛选 UI。
- 数据库 migration 版本管理。
- 数据库备份/恢复工具。

### 5.3 项目管理

REST：

```http
GET    /api/projects
POST   /api/projects
DELETE /api/projects/:id
```

已完成：

- 添加项目。
- 删除项目。
- 列出项目。
- 项目绑定本地目录。
- 添加项目时自动创建 primary worktree。

未完成：

- 项目权限模型。
- 项目搜索/分组。
- 多 workspace 绑定。
- 项目导入向导。

### 5.4 Worktree 和 Workspace Tabs

REST：

```http
GET    /api/worktrees
POST   /api/worktrees
POST   /api/worktrees/refresh
DELETE /api/worktrees/:id

GET    /api/workspace/tabs
POST   /api/workspace/tabs
PUT    /api/workspace/tabs/:id
DELETE /api/workspace/tabs/:id
```

已完成：

- 列出项目 worktree。
- 创建 Git worktree。
- 刷新 worktree 信息。
- 删除非 primary worktree。
- 创建、更新、删除 workspace tab。
- tab 支持 `terminal`、`vcs`、`editor`、`diffViewer` 等类型元数据。

未完成：

- Web UI 中完整 worktree 创建向导。
- Web UI 中完整 tab 管理行为，例如关闭、重命名、固定、颜色编辑。
- 多编辑器 tab 的真实编辑器路由。
- diff viewer 独立视图。

### 5.5 文件管理

REST：

```http
GET    /api/files/list
GET    /api/files/read
PUT    /api/files/write
GET    /api/files/search
GET    /api/files/browse-directories
POST   /api/files/create
POST   /api/files/mkdir
POST   /api/files/rename
DELETE /api/files/delete
```

已完成：

- 列出项目内文件和目录。
- 读取文本文件。
- 写入文件。
- 创建文件。
- 创建目录。
- 重命名文件或目录。
- 删除文件或目录。
- 搜索文本文件内容。
- 路径安全校验，拒绝根路径、盘符前缀和 `..` 穿越。
- 文件写操作写入审计日志。
- 新增 core 端目录浏览接口 `browse-directories`，用于 Web UI 文件夹选择器。

`browse-directories` 特点：

- 不使用浏览器本地文件选择器。
- 所有目录来自 core 所在机器的文件系统。
- 未传 `path` 时返回安全默认入口，例如当前目录、用户目录、`C:\`。
- 传入 `path` 时返回该目录的子目录列表。
- 避免扫描全部 Windows 盘符，防止不可访问驱动器导致阻塞。

`read` 特点（已增强）：

- 文本文件返回 UTF-8 内容，超过 2 MB 以 `tooLarge: true` 标记并只读打开，防止意外覆盖。
- 图片（png/jpg/gif/webp/bmp/ico/svg/avif）返回 base64 编码 + mime 类型，上限 8 MB，超出返回 `tooLarge: true`。
- 二进制文件（含 NUL 字节）返回 `binary: true`，`content` 为空。
- 已修复 Windows 下 `\\?\` 前缀导致文件列表返回绝对路径而非相对路径的问题，文件 API 现在始终返回相对于项目根的路径（如 `src/app.txt`）。

未完成：

- 二进制文件查看。
- 图片/PDF/Markdown/HTML 预览。
- 大文件分块读取。
- 文件上传/下载。
- 文件 diff summary UI。
- 文件写入前确认策略。
- 目录树懒加载完整交互。

### 5.6 Git 功能

REST：

```http
GET  /api/git/status
GET  /api/git/diff
GET  /api/git/log
GET  /api/git/branches
POST /api/git/checkout
POST /api/git/branch
POST /api/git/stage
POST /api/git/unstage
POST /api/git/discard
POST /api/git/commit
POST /api/git/pull
POST /api/git/push
GET  /api/git/stash
POST /api/git/stash
POST /api/git/stash/apply
```

已完成：

- Git status。
- Git diff（带颜色分类，支持 staged 参数）。
- Git log（commit 历史，newest-first，含 shortHash/author/relativeDate）。
- 分支列表（含 current 标记）。
- checkout 分支（已有分支或新建）。
- 创建分支（create branch + optional checkout）。
- stage。
- unstage。
- discard（支持 untracked 文件删除）。
- commit（支持 stageAll）。
- pull。
- push（自动设置 upstream）。
- stash list / push / apply(pop)。
- 支持 worktree 参数。
- 空仓库状态下可以正确识别。
- status 使用 `--porcelain=v1 -b -uall`，可以显示深层未跟踪文件。
- 已修复 `upsert_worktree` 中 SQLite 互斥锁自死锁（worktrees/refresh 和 create worktree 之前会永久挂起，现已修复）。

未完成：

- merge/rebase/cherry-pick。
- conflict 解决 UI。
- remote 管理。
- Git 操作权限确认。

### 5.7 远程终端

REST：

```http
GET    /api/terminal/panes
POST   /api/terminal/panes
GET    /api/terminal/panes/:id/snapshot
POST   /api/terminal/panes/:id/input
POST   /api/terminal/panes/:id/resize
DELETE /api/terminal/panes/:id
```

WebSocket 事件：

```text
terminalOutput
paneOwnershipChanged
```

已完成：

- 创建 terminal pane。
- 关闭 terminal pane。
- 列出 terminal pane。
- 发送输入。
- resize。
- snapshot。
- 终端输出通过 WebSocket 推送。
- 输出使用 base64 原始 VT bytes。
- Web UI 使用 xterm.js 渲染终端。
- 浏览器端已验证可以打开终端并正常显示命令输出。

未完成：

- 多客户端 pane ownership 的完整协调策略。
- 断线重连后的完整终端屏幕重放策略。
- 终端滚back 持久化。
- 命令执行权限确认。
- 终端环境变量/启动 shell 配置 UI。
- Linux/macOS PTY 后端集成验证。

### 5.8 对话和工具调用事件

REST：

```http
GET  /api/conversations
POST /api/conversations
GET  /api/conversations/:id/messages
POST /api/conversations/:id/messages
```

WebSocket 事件：

```text
message.stream
tool.call
tool.result
confirmation.requested
turn.completed
```

已完成：

- 创建 conversation。
- 列出 conversation。
- 列出 messages。
- 发送 user message。
- 生成基础 assistant response。
- 消息持久化。
- WebSocket 事件结构已预留。

未完成：

- 真实 LLM provider 集成。
- agent 循环。
- 工具注册表的完整执行编排。
- 工具调用权限确认。
- thinking/tool call/file diff summary 的完整 UI 展示。
- 取消、恢复、队列和任务状态。

### 5.9 WebSocket RPC

路径：

```text
/ws/rpc
```

已完成 RPC 方法：

- `project.list`
- `terminal.list`
- `terminal.create`
- `terminal.input`
- `terminal.resize`
- `terminal.snapshot`
- `terminal.close`
- `conversation.list`
- `conversation.create`
- `conversation.send`

已完成事件：

- `terminalOutput`
- `paneOwnershipChanged`
- `message.stream`
- `turn.completed`

未完成：

- 文件、Git、workspace 的完整 RPC 方法映射。
- RPC protocolVersion 握手。
- 兼容性测试矩阵。
- TypeScript/Kotlin/Swift SDK。

## 6. Web UI 已完成功能

### 6.1 整体布局

已完成：

- MUXY 风格桌面工作台布局。
- 左侧 core/project/conversation 侧栏。
- 中间主工作区。
- 右侧 Files/Git/Events 面板。
- 顶部 Terminal/Conversation 模式切换。
- 底部/侧边工具入口。
- 本地保存 core 连接信息。

未完成：

- 移动端布局。
- PWA。
- 更完整的主题配置。
- 多窗口/多标签工作台。

### 6.2 Core 连接管理

已完成：

- 添加 core。
- 编辑 alias、endpoint、api key。
- 删除 core。
- 支持多个 core 连接元数据。
- 当前 active core 用 Zustand 持久化到浏览器 localStorage。

未完成：

- API key 安全存储。
- 连接测试按钮。
- pairing flow。
- 多 core 同屏并行操作。

### 6.3 项目添加和文件夹选择

已完成：

- 添加项目名称和路径。
- 新增 `Browse` 按钮。
- 打开 core-backed 文件夹选择器。
- 可输入路径并 `Open`。
- 可浏览子目录。
- 可返回父目录。
- 可选择文件夹并回填项目路径。
- 根据路径自动推断项目名称。

未完成：

- 文件夹收藏。
- 最近目录。
- 面包屑导航。
- 搜索目录。
- 权限错误的更细说明。

### 6.4 终端模式

已完成：

- 新建 terminal pane。
- 显示 pane tab。
- 使用 xterm.js 渲染。
- 用户输入写回 core。
- ResizeObserver 自动 fit 并通知 core resize。
- 接收 WebSocket `terminalOutput` 并写入 xterm。
- 浏览器测试已验证终端输出可见。

未完成：

- 复制/粘贴增强。
- 断线重连状态提示和自动恢复。
- pane 关闭按钮 UI 完善。
- 多 pane 分屏。
- 终端搜索。

### 6.5 对话模式

已完成：

- 会话列表。
- 消息流展示。
- 输入消息并发送。
- 自动创建 conversation。
- 接收 `message.stream` 事件。

未完成：

- 真实 AI 流式文本。
- tool call 卡片。
- permission/confirmation 卡片。
- thinking 展示。
- 文件 diff summary。
- 任务取消/恢复。

### 6.6 文件面板

已完成：

- 列出项目根目录文件。
- 选择文件。
- 读取文件内容。
- 编辑文本内容。
- 保存文件。
- 创建新文件。

未完成：

- 递归目录树。
- 创建目录 UI。
- 删除/重命名 UI。
- 文件搜索 UI。
- 二进制/图片/Markdown 预览。
- 多文件编辑 tab。

### 6.7 Git 面板

已完成：

- 显示 branch、ahead、behind。
- 显示 changed files。
- 选择文件查看 diff。
- stage/unstage。
- commit。
- refresh。

未完成：

- pull/push UI。
- branch 切换/创建 UI。
- commit history UI。
- conflict resolver。
- stash UI。

### 6.8 Events 面板

已完成：

- 展示 WebSocket 实时事件。
- 便于调试 terminal/conversation 事件。

未完成：

- 事件筛选。
- 事件详情 JSON 展开。
- 持久化事件日志查看。

## 7. API 文档

已有 API 文档：

- `docs/api/overview.md`
- `docs/api/auth.md`
- `docs/api/rpc-protocol.md`
- `docs/api/terminal.md`
- `docs/api/conversation.md`
- `docs/api/files.md`
- `docs/api/workspace.md`
- `docs/api/errors.md`
- `docs/api/openapi.json`

已完成：

- REST 和 WebSocket 协议基本说明。
- 鉴权说明。
- Terminal API 说明。
- Conversation API 说明。
- Files API 说明。
- Workspace/Git API 说明。
- OpenAPI JSON 覆盖 REST 主要接口。

未完成：

- OpenAPI 与代码的自动同步。
- SDK 示例。
- Android/macOS 客户端完整接入教程。
- API changelog。
- `/api/v1` 版本前缀。

## 8. 测试和验收

### 8.1 Core 检查

```bash
gofmt -w core
go -C core test ./...
go -C core build ./cmd/evcod-core
```

完整脚本：

```bash
test_scripts/run_full_tests.sh
```

### 8.2 Web UI 构建

```powershell
cd webui
npm run build
```

### 8.3 浏览器烟测

```powershell
cd webui
npm run test:smoke
```

### 8.4 全流程测试

```powershell
cd webui
npm run test:full-flow
```

### 8.5 新功能回归测试

```powershell
cd webui
npm run test:feature-flow
```

覆盖：

- 文件列表返回相对路径（Windows `\\?\` 修复验证）。
- 文本 / 图片（base64）/ 二进制文件 read。
- 文件搜索。
- git log（历史）、branches、checkout、branch create。
- `worktrees/refresh` 无死锁（8 秒超时断言）。
- stash push / list / pop。
- 浏览器中 Files 树展开、文件打开（编辑器）。
- 浏览器中 Git History 面板展示 commit。

### 8.6 当前已验证结论

已通过：

- `gofmt`
- `go test ./...`
- `go build ./cmd/evcod-core`
- `npm run build`
- `npm run test:smoke`
- `npm run test:full-flow`
- `npm run test:feature-flow`

## 9. 当前主要限制

- 当前在 macOS 环境完成闭环验证；Windows 差异已隔离在 `platform/win`，仍需要 Windows 真机/CI 做最终验证。
- 默认建议本机或可信局域网访问，不建议公网裸连。
- 未内置 TLS/WSS。
- API key 是全局 key，尚未分权限。
- Web UI 会把 core 连接信息保存到浏览器 localStorage。
- Conversation 目前是基础消息流和占位 assistant response，不是真实 AI agent。
- 文件面板目前是轻量文本编辑器，不是完整 IDE。
- Git UI 只覆盖常用 status/diff/stage/commit，pull/push API 已有但 UI 未完整接入。
- 终端 pane 的输出历史没有完整持久化 replay。
- 还没有正式的安装器、Windows Service、macOS LaunchAgent 或 Linux systemd 安装流程。

## 10. 后续路线

### 10.1 MVP 收口

- 完善 pane 关闭、重连、复制粘贴和状态提示。
- 完善 Files 面板的目录树、删除、重命名、搜索和预览。
- 完善 Git 面板 pull/push/branch/history。
- 完善 workspace tab 的关闭、重命名、固定和多 tab 内容区。
- 给 core 增加更完整的单元测试。
- 给 REST API 增加自动化协议测试。

### 10.2 AI 工具调用

- 接入真实 LLM provider。
- core 内实现 agent loop。
- 注册 terminal/file/git/project 工具。
- Web UI 展示 tool call、tool result、confirmation。
- 高危操作确认策略。
- 支持任务取消、恢复和历史 replay。

### 10.3 安全

- pairing flow。
- device token。
- token scope。
- TLS/WSS。
- IP allowlist。
- 审计日志导出。
- 高危操作策略配置。

### 10.4 跨平台

- Linux PTY/forkpty 后端。
- macOS PTY 后端。
- Windows Service。
- macOS LaunchAgent。
- Linux systemd。

### 10.5 客户端生态

- Android 原生客户端。
- macOS/iOS 客户端。
- Web UI PWA。
- TypeScript/Kotlin/Swift SDK。

## 11. 使用建议

当前项目最适合按以下方式继续推进：

1. 先保持 Windows 本机/局域网闭环稳定。
2. 优先补齐 Web UI 中已经有 API 但 UI 不完整的功能，例如文件删除/重命名、Git pull/push、pane close。
3. 再接入真实 AI agent，因为 agent 会依赖 terminal/file/git/project 工具的稳定性。
4. 在开放局域网或公网访问前，先完成 TLS、权限和确认策略。
