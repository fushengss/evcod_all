# evcod 代码审计报告

审计日期：2026-06-05  
审计目录：`C:\sam5440files\code\evcod_all`  
重点范围：`evcod/core`、`evcod/webui`、`evcod_warp`、`evcod/docs`、`evcod/test_scripts`、`evcod/dev.command`、根目录 HAPI 设计文档。  
审计状态：以当前磁盘内容为准。审计期间 `evcod` 工作树已有未提交修改，涉及 `core/internal/api/router.go`、`core/internal/app/app.go`、`core/internal/domain/models.go`、`core/internal/services/services.go`、`core/internal/store/store.go`、`webui/src/api.ts`、`webui/src/types.ts`。

## 1. 执行摘要

`evcod` 当前已经具备本地 Go core、React Web UI、文件/Git/终端/会话/agent relay 的雏形，但安全边界仍停留在 MVP 级别。最需要优先处理的是：文件删除接口可在空路径时删除项目根目录、路径安全没有处理 symlink/junction、API key 泄漏面过大、请求/文件/Git/WebSocket 缺少资源上限、`/ws/relay` 可伪造任意事件。

工程化方面，Go 包可以编译测试但没有 `_test.go` 单元测试；`evcod_warp` 的 6 个 Node 测试通过；Web UI 当前 `node_modules` 处于残缺状态，导致 `npm run build` 失败，且 `dev.command`/`run_full_tests.sh` 只判断目录是否存在，会误跳过依赖安装。

文档方面，当前实现使用 JSON 文件状态存储，但文档多处仍描述 SQLite；终端实现文档提到 `portable-pty`，当前 Go 实现实际使用 Unix PTY，Windows 使用普通 pipe；端口文档同时出现默认 `4865` 和开发脚本 `10065`，容易误导接入。

## 2. 已执行验证

| 命令 | 结果 | 备注 |
|---|---:|---|
| `go test ./...` in `evcod/core` | 通过 | 所有包显示 `[no test files]` |
| `go vet ./...` in `evcod/core` | 通过 | 未发现 vet 级别问题 |
| `npm test` in `evcod_warp` | 通过 | 6/6 tests passed |
| `npm audit --audit-level=low --registry=https://registry.npmjs.org` in `evcod/webui` | 通过 | 0 vulnerabilities |
| `npm audit --audit-level=low` with current mirror | 失败 | `registry.npmmirror.com` 返回 security API not implemented |
| `npm run build` in `evcod/webui` | 失败 | `tsc` not recognized |
| `npm ls --depth=0` in `evcod/webui` | 失败 | 主要依赖均为 missing，只有少量平台包 extraneous |
| `npm ci` in `evcod/webui` | 失败 | Windows EPERM，无法 unlink `node_modules/@esbuild/win32-x64/esbuild.exe` |

## 3. 高优先级问题

### 3.1 Critical：文件删除接口可删除整个项目根目录

证据：
- `evcod/core/internal/api/router.go:275` 的 `fileDelete` 直接从 query 读取 `path` 并调用 `Files.Delete`，没有显式限制 HTTP method。
- `evcod/core/internal/services/services.go:509-514` 中 `Delete` 调用 `os.RemoveAll(target)`。
- `evcod/core/internal/services/services.go:1205-1212` 中 `safeJoin` 将 `""` 或 `"."` 清理为项目 root。

影响：
- 任何持有 API key 的调用方只要请求 `/api/files/delete?projectId=<id>&path=`，即可递归删除整个项目目录。
- 前端目前只对树节点删除做确认，服务端没有兜底保护；绕过前端或误调用 API 会造成不可恢复的数据丢失。

建议：
- 服务端拒绝空路径、`.`、`/`、`\`、项目根等目标。
- `fileDelete` 必须只允许 `DELETE`，且所有文件写入/删除/rename endpoint 都应做方法白名单。
- 对目录删除增加服务端二次字段，例如 `{ recursive: true, expectedPath: "..." }`，并在服务端校验 target 不等于 root。
- 增加回归测试：空路径、`.`、根目录、大小写变体、Windows drive/root 均必须失败。

### 3.2 High：symlink/junction 可绕过项目根目录边界

证据：
- `evcod/core/internal/services/services.go:1205-1225` 的 `safeJoin` 只做 lexical prefix 检查，没有 `EvalSymlinks` 或 Windows junction/reparse point 处理。
- 读写删搜都依赖该路径函数：`Read`、`Write`、`Create`、`Rename`、`Delete`、`Search`。

影响：
- 项目内若存在 `link -> C:\Users\...\outside` 或 junction，API 可读取、写入、搜索项目外文件。
- 删除路径穿过链接时可能影响项目边界外的数据，破坏“项目根目录隔离”的安全承诺。

建议：
- 对 root 和 target 的真实路径做 `EvalSymlinks` 后校验。
- 对写入/删除采用 no-follow 策略，至少拒绝路径任一中间组件为 symlink/junction。
- Windows 上显式检测 reparse point。
- 增加 symlink/junction 越界测试。

### 3.3 High：API key 暴露面过大，且会泄漏给子进程和 Git hooks

证据：
- `evcod/core/internal/app/app.go:46-47` 将 `EVCOD_CORE_URL`、`EVCOD_API_KEY` 写入全局进程环境。
- `evcod/core/internal/app/app.go:55` 记录监听日志时输出完整 `apiKey`。
- `evcod/core/internal/services/services.go:1288-1291` 将 API key 注入终端子进程环境。
- `evcod/core/internal/services/services.go:1322-1325` 运行 Git 时继承进程环境，项目 Git hooks 可读取该 key。
- `evcod/webui/src/api.ts:364-377` 生成 `evcod-warp ... --api-key <key>` 命令，并由 `ConversationView` 写入终端执行。

影响：
- 任意项目脚本、shell 历史、终端录屏、进程列表、Git hook 或日志均可能泄漏 bearer key。
- key 一旦泄漏即可操作文件、终端、Git、会话等高权限 API。

建议：
- 日志永不输出完整 key，只显示前后 4-6 位或 hash。
- 不要用 `os.Setenv` 设置全局 key；需要给 agent 的能力应使用短期、作用域受限 token。
- `runGit` 和普通 terminal 默认不继承 `EVCOD_API_KEY`，仅 agent launcher 以更安全通道获取短期 token。
- 避免在 Web UI 拼接含 key 的命令；改为 core 侧创建 agent 会话并通过受控 process manager 启动。

### 3.4 High：请求体、文件读取、搜索、Git 输出和 WebSocket 缺少资源上限

证据：
- `evcod/core/internal/api/router.go:755-761` 直接 `json.NewDecoder(req.Body).Decode`，没有 `MaxBytesReader`。
- `evcod/core/internal/services/services.go:435` 读文件使用 `os.ReadFile` 一次性读入。
- `evcod/core/internal/services/services.go:517-540` 搜索会遍历目录并读取文件，没有最大文件大小、最大文件数或空 query 限制。
- `evcod/core/internal/services/services.go:1322-1329` `runGit` 使用 `CombinedOutput`，没有超时和输出上限。
- `evcod/core/internal/app/app.go:48-52` HTTP server 只有 `ReadHeaderTimeout`，没有 `ReadTimeout`、`WriteTimeout`、`IdleTimeout`。
- `evcod/core/internal/api/router.go:713-748` WebSocket relay 没有 read limit、write deadline、ping/pong。

影响：
- 大 JSON、大文件、大仓库、巨型 diff、空搜索 query、挂起的 Git 命令均可造成内存、CPU、IO 或 goroutine 耗尽。
- 本地服务默认 loopback 降低风险，但一旦绑定非本机或 token 泄漏，即可被远程触发。

建议：
- HTTP body 上限，例如 2-10 MB，按 endpoint 区分。
- 文件预览按文档实现 2 MB 文本、8 MB 图片上限；搜索跳过大文件和二进制文件。
- Git 命令使用 `exec.CommandContext`，设置超时、输出截断和错误分类。
- WebSocket 设置 `SetReadLimit`、read/write deadline、ping/pong、慢客户端断开策略。

### 3.5 High：`/ws/relay` 可伪造任意事件

证据：
- `evcod/core/internal/api/router.go:713-748` 中 `relayWebsocket` 接受客户端任意 JSON。
- `evcod/core/internal/api/router.go:729-736` 只要 `event.Event` 非空就 `Publish` 到全局 hub。
- `evcod/core/internal/events/hub.go:34-42` 广播事件时没有来源、schema、权限或 namespace 校验。

影响：
- 任意持 key 的客户端可以伪造 `turn.completed`、`terminalOutput`、`agent.lock.changed` 等事件，欺骗 UI 和 agent 控制流。
- 大 payload 会被广播到所有订阅者，形成放大和内存压力。

建议：
- relay 仅允许 agent bridge 发布明确白名单事件。
- 区分 inbound event 与 server generated event，不允许客户端发布 server-only 事件名。
- 每类事件定义 schema 和 payload 大小限制。
- agent session lock、message append 等状态变化应走 REST/RPC 命令接口，不应靠任意事件广播。

## 4. 中优先级问题

### 4.1 CORS、WebSocket origin、query token 过宽

证据：
- `evcod/core/internal/api/router.go:27` `CheckOrigin` 恒 true。
- `evcod/core/internal/api/router.go:88-93` 允许 header token 或 query token。
- `evcod/core/internal/api/router.go:794-798` CORS `Access-Control-Allow-Origin: *`。
- `evcod/webui/src/api.ts:380-382` WebSocket 使用 `?token=<apiKey>`。

影响：
- 默认绑定 loopback 时风险较低，但绑定 `0.0.0.0`、反代或远程访问时，任意网页 origin 可连接。
- query token 更容易进入日志、浏览器历史、代理日志。

建议：
- 默认只允许 loopback origin；非 loopback 绑定必须显式配置 allowed origins。
- WebSocket 优先使用协议级认证或短期 ticket，避免长期 API key 出现在 URL。
- 启动时若绑定非 loopback，输出安全警告并要求显式确认。

### 4.2 状态文件非原子写入，且缺少跨进程锁

证据：
- `evcod/core/internal/store/store.go:387-398` 直接 `json.MarshalIndent` 后 `os.WriteFile` 覆盖状态文件。
- `Store` 只有进程内 mutex，没有文件锁。

影响：
- 进程崩溃、断电、杀进程或两个 core 实例同时使用同一 DB 时，状态 JSON 可能截断或丢更新。
- API key、项目、会话、消息、agent lock 状态都在同一文件，损坏面很大。

建议：
- 写临时文件、flush/fsync、atomic rename。
- 引入跨进程文件锁。
- 启动时检测损坏并保留备份。
- 若仍使用 JSON 文件，增加周期性备份和 schema version。

### 4.3 Agent session 绑定存在并发竞态

证据：
- `evcod/core/internal/services/services.go:1060-1096` `Bind` 先查询 `AgentSessionByConversation`，再 `UpsertAgentSession`。
- store 内未提供按 conversationID 的原子唯一 upsert。

影响：
- 并发绑定同一 conversation 时可能创建重复 agent session。
- lock version 语义会被多个 session 分裂，导致 UI 和 agent 状态不一致。

建议：
- 在 store 层提供 `UpsertAgentSessionByConversation`，在同一锁内完成查找和写入。
- 将 conversationID 作为唯一键。
- 增加并发 bind/acquire/release 测试。

### 4.4 Git 错误被吞掉，用户难以判断真实状态

证据：
- `Git.Status`、`Branches`、`Stashes` 等查询多处忽略 `runGit` 错误，返回空状态。
- `Git.Log` 出错时返回空列表且 nil error。

影响：
- 非 Git 目录、Git 命令缺失、权限错误、仓库损坏都会表现为“空状态”，误导用户继续执行写操作。

建议：
- 所有 Git 查询返回结构化错误。
- UI 区分“无变更”和“Git 查询失败”。
- 对 Git 命令不存在、非仓库、权限失败设置专门错误码。

### 4.5 `Browse` 可浏览整个文件系统

证据：
- `evcod/core/internal/services/services.go:380-421` 目录浏览从 home、盘符根、`/` 开始列目录。

影响：
- 持 key 的客户端可以枚举本机目录结构，并选择任意目录作为项目。
- local-first 场景可以接受，但它是敏感能力，应明确授权。

建议：
- 增加配置：允许浏览 roots，例如 home、workspace roots。
- UI 首次使用时说明授权边界。
- 对远程绑定或多用户场景默认关闭全盘浏览。

### 4.6 终端生命周期恢复不准确

证据：
- `NewTerminalService` 会把持久化 pane 标为 `running` 后放回 map，但重启后没有真实进程/input。
- `waitTerminal` 标记 exited，但不从 map 清理 fd/pipe 和 pane 实例。

影响：
- 重启后 UI 可能显示虚假的 running pane。
- 长时间运行后 dead pane 和 buffer 可能堆积。

建议：
- 启动时清理或标记所有旧 pane 为 `exited`。
- terminal 生命周期统一由一个 cleanup 方法关闭 fd、kill process、清 map、写 store、发事件。

### 4.7 API key 明文存储和非恒定时间比较

证据：
- `evcod/core/internal/store/store.go:23` 状态中保存 `APIKeys []string`。
- `evcod/core/internal/store/store.go:76-83` 直接字符串比较。

影响：
- 状态文件泄漏即泄漏完整 key。
- 本地 timing 风险较低，但可避免。

建议：
- 存储 key hash，例如 HMAC-SHA256 或 Argon2id hash。
- 比较使用 `crypto/subtle.ConstantTimeCompare`。
- 支持 key ID、创建时间、轮换和撤销历史。

## 5. 前端问题与优化空间

### 5.1 API key 被持久化到 localStorage

证据：
- `evcod/webui/src/store.ts:43-80` 使用 Zustand `persist` 持久化整个 store。
- `evcod/webui/src/types.ts:1-6` `CoreConnection` 包含 `apiKey`。
- `evcod/webui/src/components/Sidebar.tsx:172` API key 输入框保存到 store。

影响：
- 任意 XSS、浏览器插件、同源资源、用户导出的浏览器 profile 都能读取 key。

建议：
- 不持久化完整 key，改为 session 内存态、系统 keychain、credential manager 或短期 ticket。
- 若必须持久化，至少提供“记住此设备”选项和清除凭据按钮。
- Zustand persist 使用 `partialize` 排除敏感字段。

### 5.2 Web UI 通过终端注入 agent 启动命令

证据：
- `evcod/webui/src/components/ConversationView.tsx:127-145` 创建 pane 后把 `agentCommand` 直接写入终端。
- `evcod/webui/src/api.ts:364-377` `agentCommand` 把 API key、core endpoint、conversation id 拼进 shell 命令。

影响：
- API key 暴露在终端输入、scrollback、shell history、进程列表和日志中。
- `shellQuote` 只覆盖基础字符，不能保证跨 Windows cmd、PowerShell、bash 的一致安全。

建议：
- 将 agent 启动迁移到 core 或 warp 管理进程，不通过交互式终端输入含密钥命令。
- 如果仍需终端启动，使用环境变量临时注入、stdin secret 或短期 token，并关闭 shell history。
- 将 `agentCommand` 按平台分支处理 quoting，不要用单一双引号策略覆盖所有 shell。

### 5.3 破坏性 Git/File 操作依赖前端确认，服务端没有防护

证据：
- `FilesPanel` 对删除做确认，但服务端仍允许直接删除。
- `GitPanel` 对 discard 做确认，但服务端直接执行 `git checkout -- <paths>`。

影响：
- 脚本、恶意页面或误调用 API 能绕过前端确认。
- 对未跟踪文件、目录和 symlink 的边界处理不够明确。

建议：
- 服务端为所有破坏性操作增加参数级校验和审计日志。
- 对 discard/delete/stash/pop 等操作建立统一风险模型。

### 5.4 WebSocket 重连固定间隔，无退避和可见错误信息

证据：
- `evcod/webui/src/App.tsx:127-163` socket close 后 1600ms 固定重连。

影响：
- core 不可用时持续重连，日志和 UI 状态抖动。
- 用户无法区分鉴权失败、网络失败、core 未启动。

建议：
- 指数退避和最大重试间隔。
- WebSocket close code/reason 可见化。
- 鉴权失败时停止重试并提示重新输入 key。

### 5.5 Markdown renderer 安全方向正确，但链接策略仍需收紧

证据：
- `evcod/webui/src/markdown.tsx:3-4` 明确不使用 `dangerouslySetInnerHTML`。
- `evcod/webui/src/markdown.tsx:24-31` 允许 `http(s):`、`mailto:`、`#`、`/`。

影响：
- XSS 风险较低，但外链可追踪用户、`mailto:` 可泄漏上下文。

建议：
- 对外链增加可选确认或安全提示。
- 相对链接策略与本地文件预览隔离，避免将 markdown 中 `/api/...` 当作同源操作入口。

## 6. `evcod_warp` 问题与优化空间

### 6.1 relay 使用长期 API key 的 query token

证据：
- `evcod_warp/src/core-bridge.js:113` 连接 `/ws/relay?token=<apiKey>`。

影响：
- 与 core 相同，key 容易进入 URL 日志或调试输出。

建议：
- 使用短期 relay ticket。
- relay ticket 只允许指定 conversation/session 范围。

### 6.2 子进程环境继承过宽

证据：
- `evcod_warp/src/transports/jsonl.js:13-18`、`evcod_warp/src/transports/jsonrpc.js:17-22` 通过 `{ ...process.env }` 继承全部环境变量。

影响：
- Agent 后端进程会获得用户环境中的所有 token、代理配置和凭据。
- 若 agent 工具链执行项目代码，泄漏面进一步扩大。

建议：
- 默认最小环境变量白名单。
- 明确传递 PATH、HOME、必要代理变量；敏感变量按 allowlist。
- 支持 `--env` 或配置文件显式授权。

### 6.3 请求无超时，JSON-RPC pending 可能永久悬挂

证据：
- `evcod_warp/src/core-bridge.js` fetch 请求无 timeout。
- `evcod_warp/src/transports/jsonrpc.js:30-37` pending request 没有超时。

影响：
- core 或 backend 卡住时 CLI 可能永久挂起。
- session lock 可能长时间不释放。

建议：
- fetch 使用 `AbortController` 默认超时。
- JSON-RPC request 增加超时和 cancel。
- `SessionController.runPrompt` 使用 `finally` 尽最大努力释放 lock，并记录失败。

### 6.4 进程关闭不完整

证据：
- `evcod_warp/src/transports/jsonl.js:41-44`、`jsonrpc.js:70-74` 只 `child.kill()`，未等待 close，也没有升级 kill。

影响：
- Windows 或长时间运行的 agent backend 可能残留进程。

建议：
- close 后等待 `close` 事件，超时后强制 kill。
- 关闭 stdin/stdout readline，避免事件监听残留。

## 7. 工程化与文档问题

### 7.1 Web UI 依赖目录残缺，但脚本会误跳过安装

证据：
- 当前 `evcod/webui/node_modules` 存在，但 `npm ls --depth=0` 显示 React、Vite、TypeScript 等均 missing。
- `evcod/dev.command:66-69` 和 `evcod/test_scripts/run_full_tests.sh:135-139` 只判断 `node_modules` 目录是否存在。

影响：
- `npm run build` 失败：`tsc` not recognized。
- 用户运行 dev/test 脚本时会跳过 `npm ci`，继续失败。

建议：
- 脚本改为检测 `node_modules/.bin/tsc`、`node_modules/vite` 或运行 `npm ls --depth=0`。
- 失败时自动提示执行 `npm ci` 或直接重装。
- Windows 下处理 esbuild.exe 占用：提示关闭进程/杀软或用干净目录重建。

### 7.2 测试覆盖严重不足

证据：
- `go test ./...` 通过但所有 Go 包均 `[no test files]`。
- `evcod_warp` 有基础测试，但 core 关键安全边界无测试。
- Web UI E2E 脚本依赖固定端口和外部服务，当前依赖残缺时无法运行。

建议：
- 优先增加 core 单元测试：`safeJoin`、删除保护、symlink、key 校验、store 原子写、agent lock。
- 增加 API integration tests：method 限制、body limit、WebSocket relay 白名单。
- Web UI 增加 Vitest/React Testing Library 单元测试，E2E 保持少量冒烟即可。

### 7.3 测试脚本会修改源码格式

证据：
- `evcod/test_scripts/run_full_tests.sh:113-114` 执行 `gofmt -w "$CORE_PATH"`。

影响：
- 测试命令会修改工作树，不适合作为 CI 的纯验证步骤。
- 可能覆盖用户正在编辑的格式变更。

建议：
- CI 中使用 `gofmt -l` 检查，不直接 `-w`。
- 提供单独 `format` 命令用于主动格式化。

### 7.4 跨平台脚本不足

证据：
- `dev.command` 和 `run_full_tests.sh` 都是 bash 脚本。
- 当前用户环境是 Windows PowerShell，虽然可通过 Git Bash/WSL 执行，但 README 未明确。

建议：
- 增加 PowerShell 脚本，例如 `dev.ps1`、`run_full_tests.ps1`。
- 或在 README 明确需要 Git Bash/WSL。

### 7.5 文档与实现不一致

证据：
- `evcod/docs/api/conversation.md` 和 `project-overview.zh-CN.md` 多处描述 SQLite，但实现是 JSON 文件 store。
- `evcod/docs/api/terminal.md` 描述 Windows 使用 `portable-pty`/ConPTY，但当前 Go 实现 Windows 是 pipe 模式。
- `evcod/docs/api/files.md` 描述搜索文件 up to 1 MB、文件预览 2 MB/8 MB 上限，但实现没有这些上限。
- 文档和代码同时出现默认端口 `4865` 与开发脚本端口 `10065`，需要明确“产品默认”和“dev/e2e 默认”的关系。

建议：
- 将 API docs 标记为“当前实现”而不是“目标设计”。
- 更新存储、终端、文件大小限制和端口说明。
- 为规划内容单独放入 roadmap，避免 API 文档承诺未实现行为。

## 8. 可优化空间

- 路由层当前集中在一个大文件，建议将 files/git/terminal/conversation/agent 分文件组织，便于测试和审计。
- `services.go` 过大，建议按 service 拆分，并为每个 service 注入接口，便于 mock。
- 错误码目前多为 `bad_request`，建议定义稳定错误 taxonomy：`invalid_path`、`not_found`、`forbidden`、`timeout`、`resource_limit`、`git_failed`。
- 所有 destructive action 建议记录审计日志，包括 actor、project、path、command、结果。
- 文件写入建议支持 optimistic concurrency：保存时带 lastModified/hash，避免覆盖外部变更。
- Git 操作建议增加 dry-run 或 preflight，特别是 pull/push/stash pop/discard。
- agent lock 建议增加 lease/TTL，防止 agent 崩溃后永久锁定。
- terminal output 中可能包含秘密，snapshot 持久化和广播需要有隐私策略。

## 9. 建议优先级

P0：
- 修复空路径删除项目根。
- 移除日志和命令行中的完整 API key。
- 为文件/搜索/Git/HTTP/WebSocket 增加资源上限。
- 限制 `/ws/relay` 事件白名单。

P1：
- symlink/junction 越界防护。
- store 原子写和文件锁。
- API method 白名单和错误码。
- Web UI 不持久化长期 API key。

P2：
- 文档与实现对齐。
- Windows PowerShell 脚本。
- 拆分 service/router 并补测试。

## 10. 附录：审计局限

- 未运行完整 Web UI E2E，因为当前 `node_modules` 残缺，且 `npm ci` 在 Windows 上因 `esbuild.exe` EPERM 失败。
- 未实际发起 destructive API 验证，避免误删用户文件；相关结论来自代码路径审计。
- subAgent 前端审计因模型容量失败，前端结论由主审计线程完成。
