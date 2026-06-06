# evcod 文档与工程化补充审计

审计日期：2026-06-05  
范围：`evcod/docs`、`evcod/test_scripts`、`evcod/dev.command`、根目录 `HAPI-*.md`、`evcod_warp`。

## 1. WebSocket RPC 文档与实现不一致

证据：
- `evcod/docs/api/rpc-protocol.md:48` 与 `evcod/docs/project-overview.zh-CN.md:473` 声称 `/ws/rpc` 支持 `terminal.create/input` 等 RPC 方法。
- `evcod/core/internal/api/router.go:694-711` 当前 `websocket` handler 只订阅 event hub 并向客户端写事件，没有读取客户端 request，也没有 request/response 分派。

影响：
- 外部客户端按文档接入会发现 RPC 请求不可用。
- WebSocket 能力边界被误解，后续 SDK 也会生成错误假设。

建议：
- 短期：把 `/ws/rpc` 文档改成 WebSocket event stream。
- 长期：实现真正 request/response RPC dispatcher，并补协议测试。

## 2. 存储、审计与文件限制文档不符合实现

证据：
- `evcod/docs/project-overview.zh-CN.md:191`、`evcod/docs/api/conversation.md:3`、`evcod/docs/api/files.md:26` 描述 SQLite 表、`audit_logs` 和文件审计。
- 实际 `evcod/core/internal/store/store.go:22` 是 JSON state，文件写操作 `evcod/core/internal/services/services.go:459` 没有审计落库。
- `evcod/docs/project-overview.zh-CN.md:319` 描述 read 有 2 MB/8 MB 上限，`evcod/docs/api/files.md:45` 描述 search 只查 1 MB 文本；实际 `services.go:435` 和 `services.go:528` 都直接 `os.ReadFile`。

影响：
- 误导备份、迁移、合规和容量规划。
- 用户会相信已有 `tooLarge` 保护，但当前实现没有。

建议：
- 文档立即改为 JSON state 当前实现。
- 如果 SQLite/audit 是目标，移入 roadmap，不写成已实现能力。
- 文件大小限制要么落地实现，要么从 API 文档删除承诺。

## 3. OpenAPI 明显滞后

证据：
- `evcod/docs/api/openapi.json` 只覆盖少量路径。
- 实际 `evcod/core/internal/api/router.go:46-85` 包含 projects、worktrees、workspace tabs、files、git、terminal、agent、conversation、WebSocket relay 等更多路由。
- 新增的 `ChatMessage` 字段和 `AgentSession` 类型未进入 OpenAPI。

影响：
- SDK/client 生成结果不完整。
- 文档测试无法覆盖真实 API surface。

建议：
- 补全 OpenAPI 路径、schema、错误码和认证说明。
- 建立代码与 OpenAPI 同步检查，至少在 CI 中检测路由覆盖。

## 4. 脚本跨平台与可重复性问题

证据：
- `evcod/dev.command:1` 和 `evcod/test_scripts/run_full_tests.sh:1` 是 bash 脚本，当前文件为 CRLF。
- Windows PowerShell 不能直接运行这些脚本；macOS/Linux 直接执行 CRLF shebang 可能出现 `bash\r` 问题。
- `evcod/test_scripts/run_full_tests.sh:113-114` 在测试脚本中执行 `gofmt -w`，会修改源码。
- `run_full_tests.sh:5-6` 固定端口，`run_full_tests.sh:90` 的 fixture 又硬编码 `http://127.0.0.1:10065`。

影响：
- 跨平台开发入口不稳定。
- 测试命令不是纯验证，会改变工作树。
- 端口冲突或端口改动时 E2E 容易失败。

建议：
- 脚本统一 LF。
- 增加 `dev.ps1`、`run_full_tests.ps1`，或 README 明确要求 Git Bash/WSL。
- CI 使用 `gofmt -l` 或 diff 检查，单独提供 format 命令。
- `CORE_PORT`/`WEB_PORT` 支持 env override，并把 base URL 传入 fixture。

## 5. Web UI 依赖检测不足

证据：
- 当前 `evcod/webui/node_modules` 目录存在，但 `npm ls --depth=0` 显示 React、Vite、TypeScript 等主要依赖 missing。
- `evcod/dev.command:66-69` 和 `evcod/test_scripts/run_full_tests.sh:135-139` 只判断 `node_modules` 目录是否存在。
- `npm run build` 失败：`tsc` not recognized。
- `npm ci` 在当前 Windows 环境失败：无法 unlink `node_modules/@esbuild/win32-x64/esbuild.exe`。

影响：
- 脚本会误跳过依赖安装，继续进入不可用状态。
- 新开发者可能难以恢复环境。

建议：
- 检测 `node_modules/.bin/tsc`、`node_modules/vite` 或运行 `npm ls --depth=0`。
- 依赖残缺时提示清理 `node_modules` 并重新 `npm ci`。
- Windows 文档补充 esbuild.exe 被占用时的处理步骤。

## 6. warp 默认端口和鉴权链路不一致

证据：
- `evcod/dev.command:79` dev core 启动在 `10065`。
- `evcod/core/internal/services/services.go:1288-1291` 终端环境默认注入 `EVCOD_CORE_URL=http://127.0.0.1:4865`，且只有父进程已有 `EVCOD_API_KEY` 时才传 key。
- `evcod_warp/src/core-bridge.js:3` 默认 core URL 也是 `4865`。
- `evcod/webui/src/api.ts:364-377` 生成的 `evcod-warp` 命令虽然带 `--core` 和 `--api-key`，但这又引入明文 key 暴露问题。

影响：
- 在 Web terminal 里手工运行 `evcod-warp` 很容易连错端口或缺 key。
- 通过 Web UI 自动启动时可连接，但密钥进入命令行。

建议：
- core 根据实际 bind 和当前 session 生成终端环境，而不是硬编码 `4865`。
- agent 启动使用短期 token 或 core-side process manager，避免命令行明文 key。

## 7. evcod_warp 未形成完整安装包

证据：
- `evcod_warp/package.json` 是 `private: true`，只有 `bin` 声明。
- `evcod_warp` 缺 README、LICENSE、发布/安装说明。
- `evcod_warp/docs/AIAGENT_SYNC_PLAN.md` 假设用户可直接运行 `evcod-warp`。

影响：
- 未 `npm link` 或未放入 PATH 时，Web UI 注入的 `evcod-warp` 命令不可用。
- 单元测试通过不代表产品链路可用。

建议：
- 补 `evcod_warp/README.md`，说明安装、link、环境变量、支持的 agent。
- 在主项目 dev 脚本中自动 link，或使用绝对路径。
- 若只作为内部组件，改由 core 启动 wrapper，不依赖用户 shell PATH。

## 8. 参考文档状态不清

证据：
- 根目录 `HAPI-*.md` 使用 TypeScript 参考路径，但 `evcod_warp` 当前是纯 JS 包。
- `evcod_warp/docs/AIAGENT_SYNC_PLAN.md` 仍描述早期状态，例如 `/ws/relay` 未实现、`ChatService.Send` 仍生成固定 assistant，但当前代码已变化。

影响：
- 开发者会按过期路径和过期 checklist 判断进度。

建议：
- 给 `HAPI-*.md` 加“参考资料/历史设计”标识。
- 补一张 HAPI TypeScript 设计到 `evcod_warp/src/*.js` 的映射表。
- 刷新 `AIAGENT_SYNC_PLAN.md`，区分已实现、已单测、已 E2E、待设计。
