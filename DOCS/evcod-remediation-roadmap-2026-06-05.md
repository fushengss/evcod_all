# evcod 修复路线图

本文件从审计报告中提炼可执行修复任务，按风险和依赖关系排序。建议先完成 P0，再继续功能扩展。

## P0：先阻断数据丢失和凭据泄漏

1. 文件删除服务端保护
   - 拒绝空路径、`.`、项目根、盘符根、路径分隔符根。
   - `fileDelete` 只允许 `DELETE`。
   - 为删除目录增加显式 `recursive` 和 `expectedPath` 校验。
   - 添加单元测试和 API 测试。

2. API key 泄漏治理
   - `app.go` 日志移除完整 key。
   - 不再 `os.Setenv("EVCOD_API_KEY", key)` 到全局环境。
   - Git 命令执行环境剥离 `EVCOD_API_KEY`。
   - Web UI 不再拼接含 `--api-key` 的 terminal 命令。

3. 资源上限
   - HTTP body 上限。
   - 文件读取/图片预览大小上限。
   - 搜索最大文件大小、最大文件数、最短 query。
   - Git 命令 timeout 和输出截断。
   - WebSocket read limit、deadline、ping/pong。

4. Relay 事件白名单
   - `/ws/relay` 只允许 agent bridge 需要的事件。
   - 禁止客户端发布 server-only 事件。
   - 为 payload 定义 schema 和大小限制。

## P1：补安全边界和一致性

1. symlink/junction 边界
   - `safeJoin` 真实路径校验。
   - 写/删拒绝穿过 symlink/junction。
   - Windows reparse point 测试。

2. 状态存储可靠性
   - 临时文件 + fsync + rename 原子写。
   - 文件锁防多实例写。
   - 损坏备份和恢复提示。

3. agent session 一致性
   - store 内按 conversationID 原子 upsert。
   - lock 加 lease/TTL。
   - 并发测试。

4. 前端凭据存储
   - Zustand persist 排除 `apiKey`。
   - 支持 session-only key 或系统凭据存储。
   - 增加清除凭据 UI。

## P2：工程化与文档

1. Web UI 依赖修复
   - 脚本检测 `node_modules/.bin/tsc` 而不是仅检测目录。
   - 增加依赖残缺时的清晰提示。
   - 为 Windows 提供依赖重建说明。

2. 测试体系
   - Go core 增加 `_test.go`。
   - Web UI 增加 Vitest/RTL 单元测试。
   - E2E 固定端口改为可配置。
   - CI 使用 `gofmt -l`，不要在测试脚本里 `gofmt -w`。

3. 文档对齐
   - JSON store vs SQLite 描述统一。
   - Windows terminal pipe vs ConPTY 描述统一。
   - 文件大小限制按实现或目标拆分。
   - 默认端口 `4865` 与 dev/e2e `10065` 明确区分。
   - `/ws/rpc` 文档改为 event stream，或实现真实 RPC request/response。
   - 补全 OpenAPI 的 files/git/workspace/agent/relay 路由和新增 schema。
   - 刷新 `evcod_warp/docs/AIAGENT_SYNC_PLAN.md`，标记 HAPI 根文档为参考资料。

4. warp 可用性
   - 补 `evcod_warp/README.md`、安装/link 步骤和发布策略。
   - 主项目 dev 脚本自动 link `evcod-warp` 或使用绝对路径。
   - core 终端环境按实际 bind 注入 `EVCOD_CORE_URL`，避免默认端口不一致。

## 建议测试清单

- `DELETE /api/files/delete` 空 path、`.`、root 均失败。
- symlink/junction 指向项目外时，read/write/delete/search 均失败。
- 大文件读取返回 `tooLarge`，不读入完整内存。
- 空 query 搜索失败或需要最小长度。
- Git 命令超时后返回结构化错误。
- relay 发送非白名单事件被拒绝。
- agent bind 并发时只创建一个 session。
- core 崩溃或 kill 过程中状态文件不损坏。
- Web UI 刷新后不从 localStorage 恢复明文 API key。
