# Evcod 项目交接文档
> 生成时间：2026-06-06 19:50
> 当前状态：暂停开发，等待接手

---

## 一、项目概述

Evcod 是一个多 AI Agent 调度平台，目标是：
1. 让用户在终端中看到 AI Agent（如 Claude、OpenCode）的**原生界面**
2. 同时在 Web UI 的 Chat 面板中解析并展示 AI 的**结构化对话**（思考过程、工具调用、用量统计）
3. 用户可以在 Terminal/Chat 两种视图间自由切换
4. 支持多 Pane（同时运行多个 Agent）

### 技术栈
- **后端**：Go（evcod/core）
- **前端**：React + TypeScript + Vite（evcod/webui）
- **Agent 控制器**：Node.js（evcod_warp）

### 参考项目
- `参考项目/AionUi-2.1.9/` - AionUi，使用 ACP（Agent Client Protocol）结构化协议，不解析终端文本
- `参考项目/hapi/` - HAPI，包装器架构参考

---

## 二、架构核心发现（重要）

### AionUi 的消息解析方式
**AionUi 并不解析终端输出**，而是通过 ACP JSON-RPC 协议接收结构化消息。Evcod 的策略是：
- 对于原生 CLI agent（claude/codex/gemini/qwen）：运行原生 TUI + 监控 **session transcript 文件**（如 `~/.claude/projects/<encoded-cwd>/<uuid>.jsonl`）
- 对于 opencode：使用其 server/client API + 轮询消息

### Transcript 文件编码规则
Claude Code 的项目路径编码：**所有非字母数字字符替换为 `-`**
```
C:\sam5440files\code\evcod_all\evcod\.tmp\test
→ C--sam5440files-code-evcod-all-evcod--tmp-test
```

---

## 三、已完成的工作 ✅

### 1. Go 后端（核心修复）

**文件**：`evcod/core/internal/services/services.go`

#### （1）终端输入修复（ConPTY）
- 将 `creack/pty` 替换为 `aymanbagabas/go-pty v0.2.3`
- 删除了 pipe 模式的 hack（`startPipeTerminal`、`normalizePipeInput`）
- 现在所有平台都使用真正的 PTY
- 懒重生机制：`ensureAlive()` 在 snapshot/input 时自动重启死去的 Pane

#### （2）Wrapper 路径解析加固
- `findWarpScript()` 从工作目录和可执行文件目录向上搜索 `evcod_warp/bin/evcod-warp.js`
- 支持 Windows（`.cmd` wrapper）和其他平台

#### （3）完成标记
- ✅ Task #1: terminal-must-use-go-pty-conpty
- ✅ Task #3: default-to-wrapper

**go.mod** 已更新：
```go
require github.com/aymanbagabas/go-pty v0.2.3
```

### 2. Web UI 前端

#### （1）Per-pane 终端/Chat 切换
**文件**：
- `evcod/webui/src/store.ts` - 添加 `paneViews` 状态，每个 pane 独立 mode + conversationId
- `evcod/webui/src/components/PaneTabs.tsx` - **新增**，所有模式都显示的 pane 标签栏
- `evcod/webui/src/App.tsx` - 重构 workspace-area 为 PaneTabs + workspace-body
- `evcod/webui/src/styles.css` - 添加 `.pane-strip`、`.term-tab-mode` 等样式

**关键逻辑**：
- `setActivePane(id)` 让 activeConversationId 和 mode 跟随当前 pane（不再跨 pane 泄漏）
- `PaneTabs` 每个标签有 mode toggle 按钮（terminal ↔ chat）
- 每个 pane 的 mode 存储在 `paneViews[paneId].mode`

#### （2）默认从 Chat 启动 wrapper
**文件**：`evcod/webui/src/components/ConversationView.tsx`

- `send()` 函数在无 session 时自动调用 `startAgent()`
- 自动创建 pane、绑定 session、启动 wrapper
- **Bug 已修复**：使用 `activeSession.conversationId` 而非 `ensureConversation()`，避免创建重复会话
- Placeholder 改为 "Send a prompt to launch the agent"

#### （3）消息解析与 AionUi 对齐
**文件**：
- `evcod/webui/src/components/ConversationView.tsx` - `groupMessages()` + `ToolCard` 组件
- `evcod/webui/src/markdown.tsx` - Markdown 渲染
- `evcod/webui/src/messageParts.ts` - 消息解析工具

**实现的功能**：
- Thinking 块：流式时展开，完成后自动折叠（"Thought complete"）
- Tool 卡片：配对 tool_call + tool_result，显示 diff 预览（绿色/红色）
- Usage 统计：token 用量 chip
- 消息分组：`groupMessages()` 将 tool_call/tool_result 配对为一个 ToolCard

#### （4）Agent 选择器更新
**文件**：`evcod/webui/src/components/ConversationView.tsx`

```typescript
const AGENTS = ['claude', 'opencode', 'codex', 'gemini', 'qwen'];
// 默认选中 claude（不再是 fake）
const [agentType, setAgentType] = useState('claude');
```

**✅ 已完成**：
- Task #2: per-pane-terminal-chat
- Task #4: fix-parsing-and-align
- Task #9: webui-opencode-model-switching

### 3. Wrapper（evcod_warp）

#### （1）Core Bridge 增强
**文件**：`evcod_warp/src/core-bridge.js`

新增方法：
- `listMessages(conversationId)` - 获取对话消息
- `inputPane(paneId, data)` - 向 Pane 终端注入文本

#### （2）OpenCode TUI 控制器
**文件**：
- `evcod_warp/src/opencode-server.js` - OpenCode 无头服务器客户端
- `evcod_warp/src/opencode-tui.js` - TUI 控制器 + 对话拦截

**架构**：
1. 启动 `opencode serve`（无头服务器）
2. 创建 session
3. 启动 `opencode attach <url> --session <sid>`（原生 TUI）
4. 轮询 `GET /session/:id/message` 并镜像到 evcod chat
5. Chat 发送通过 `POST /session/:id/message`

#### （3）通用 Native Agent 控制器（**开发中**）
**文件**：`evcod_warp/src/native-agent.js`

**设计**：
- 为 claude/codex/gemini/qwen 提供统一接口
- 启动原生 CLI（stdio inherit → 真实界面）
- 监控 transcript 目录发现新 session 文件
- 解析 transcript JSONL 并镜像到 chat

**已修复的 bug**：
- `encodeProjectPath()` 现在正确编码（所有非字母数字字符 → `-`）
- Transcript 发现：监控目录，等 CLI 启动后自动检测新文件

#### （4）CLI 路由更新
**文件**：`evcod_warp/src/cli.js`

```javascript
const NATIVE_AGENTS = ['claude', 'codex', 'gemini', 'qwen', 'opencode'];
if (NATIVE_AGENTS.includes(agentType) && options.terminal && !options.prompt) {
  // opencode 用 OpencodeTuiController
  // 其他用 NativeAgentController
}
// 只有 fake 保留 readline 方案
```

**✅ 已完成**：
- Task #6: opencode-server-client
- Task #7: opencode-tui-orchestrator
- Task #8: route-opencode-to-tui

### 4. 测试验证

#### Go Core 测试
```bash
cd evcod/core
go test ./...
```
结果：全部通过（1.287s）

#### Wrapper 测试
```bash
cd evcod_warp
npm test
```
结果：12/12 通过

#### Browser E2E 测试（手动）
已验证的场景：
- ✅ Terminal 输入可正常输入（ConPTY echo）
- ✅ Per-pane 独立切换（pane1 terminal, pane2 chat）
- ✅ OpenCode 原生 TUI + Chat 同步
- ✅ Gomoku 游戏生成（opencode/big-pickle）

---

## 四、未完成的工作 ❌（需要接手继续）

### 关键未完成任务

#### 1. Native Agent Controller 完善（Task #11 - in_progress）

**当前状态**：基础架构完成，但 transcript 发现逻辑刚修复，未测试

**具体待做**：
1. **测试 transcript 发现**：
   - 启动 claude CLI
   - 验证 `#discoverTranscript()` 能找到新创建的 `.jsonl` 文件
   - 确认路径编码正确（`evcod_all` → `evcod-all`）

2. **验证消息解析端到端**：
   - 启动 claude
   - 在 Chat 中发送提示（如 "create hello.txt"）
   - 确认 Chat 显示：
     - User 消息
     - Thinking（如果有）
     - Tool Call（Write/hello.txt）
     - Tool Result
     - Assistant 回复

3. **修复当前的 "No messages" 问题**：
   - 原因：transcript 路径编码错误（已修复 encodeProjectPath）
   - 需要测试：清除旧 transcript 目录 → 重新启动 claude → 验证消息出现

**相关代码**：
```javascript
// evcod_warp/src/native-agent.js
async #discoverTranscript(beforeSpawn, maxWaitSec) {
  // 轮询 transcriptDir，找到新出现的 .jsonl 文件
}

// evcod_warp/src/normalizer.js
export function normalizeClaudeTranscriptLine(line) {
  // 解析 claude transcript JSONL
  // type='assistant' + message.content -> reasoning/text/tool_call
  // type='user' + tool_result blocks -> tool_result
  // type='result' -> usage
}
```

#### 2. 路由所有 Agent 到原生方案（Task #12 - pending）

**需要做**：
1. 确认 codex/gemini/qwen 的 transcript 位置和格式
2. 实现对应的 `normalizeXxxTranscriptLine` 解析器
3. 测试每个 agent 的原生界面启动

**已知信息**：
```javascript
// codex: ~/.codex/sessions/<date>/rollout-<n>.json
// gemini: ~/.gemini/sessions/<encoded-cwd>/<sessionId>.jsonl (推测)
// qwen: ~/.qwen/projects/<encoded-cwd>/<sessionId>.jsonl
```

**TODO**：
- 读取真实的 codex/gemini/qwen transcript 样本
- 实现解析器
- 更新 `native-agent.js` 中对应的 case

#### 3. 验证原生接口 + 解析拦截（Task #13 - pending）

**需要验证的场景**：
1. **Claude**：
   - 原生 CLI 正确启动（显示 ASCII logo、bypass permissions 提示）
   - 用户在终端输入 → Claude 响应
   - Chat 面板同步显示解析后的消息
   - Thinking 块正确折叠/展开

2. **OpenCode**：
   - 原生 TUI 正确显示
   - Chat 显示 opencode 响应
   - Model 切换正常

3. **其他 agent**：
   - codex/gemini/qwen（如果可用）

**测试流程**：
```bash
# 启动 core
cd evcod/core
go run ./cmd/evcod-core -bind 127.0.0.1:4865 -db test-store.json

# 启动 webui
cd evcod/webui
npm run preview -- --port 10066

# 浏览器打开 http://127.0.0.1:10066
# 设置 localStorage (API key, projectId)
# 创建 pane → 切换到 chat → 发送消息 → 验证解析
```

#### 4. 完整 E2E 测试脚本（Task #5 - pending）

**需要编写**：
```bash
#!/bin/bash
# run_full_tests.sh - 完整测试流程
# 1. 启动 core
# 2. 启动 webui
# 3. 测试 claude 原生界面 + Chat 解析
# 4. 测试 opencode 原生 TUI + Chat 同步
# 5. 测试 per-pane 切换
# 6. 清理
```

#### 5. 清理测试残留

**需要清理**：
- `~/.claude/projects/C--sam5440files-code-evcod-all-evcod--tmp-claude-native-test/` - 测试 transcript
- `/c/sam5440files/code/evcod_all/evcod/.tmp/claude-native-test/` - 测试项目目录
- 运行中的 claude/node 进程

---

## 五、关键文件清单

### Go 后端
| 文件 | 作用 |
|------|------|
| `evcod/core/go.mod` | 依赖管理（已添加 go-pty） |
| `evcod/core/internal/services/services.go` | 核心服务（Terminal, Agent, Workspace） |
| `evcod/core/internal/api/router.go` | HTTP API 路由 |
| `evcod/core/internal/domain/models.go` | 数据模型 |

### Web UI 前端
| 文件 | 作用 |
|------|------|
| `evcod/webui/src/store.ts` | 全局状态（paneViews, mode） |
| `evcod/webui/src/components/PaneTabs.tsx` | 新增 - Pane 标签栏 |
| `evcod/webui/src/components/ConversationView.tsx` | Chat 视图 + 消息解析 |
| `evcod/webui/src/components/TerminalView.tsx` | 终端视图 |
| `evcod/webui/src/api.ts` | API 客户端 |

### Wrapper
| 文件 | 作用 |
|------|------|
| `evcod_warp/src/cli.js` | CLI 入口 + 路由 |
| `evcod_warp/src/native-agent.js` | 通用原生 agent 控制器（开发中） |
| `evcod_warp/src/opencode-tui.js` | OpenCode TUI 控制器 |
| `evcod_warp/src/opencode-server.js` | OpenCode API 客户端 |
| `evcod_warp/src/normalizer.js` | 消息解析（claude/opencode） |
| `evcod_warp/src/core-bridge.js` | Core API 桥接 |

---

## 六、启动命令

### 启动 Core（开发模式）
```bash
cd evcod/core
go run ./cmd/evcod-core -bind 127.0.0.1:4865 -db .tmp/dev-store.json
```

### 启动 WebUI（开发模式）
```bash
cd evcod/webui
npm run preview -- --port 10066 --host 127.0.0.1
```

### 运行测试
```bash
# Go core 测试
cd evcod/core && go test ./...

# Wrapper 测试
cd evcod_warp && npm test

# WebUI 构建
cd evcod/webui && npm run build
```

### 获取 API Key
```bash
# 从 core 日志中提取
cat evcod/core/.tmp/dev-store.json | grep apiKey
# 或查看 core 启动日志
```

---

## 七、已知问题

1. **Native Agent Controller 测试未通过**：
   - transcript 发现逻辑刚修复，需要实际测试
   - `encodeProjectPath()` 已修复，但端到端流程未验证

2. **WebUI 持久化**：
   - localStorage 存储了 projectId 和 API key
   - 需要手动设置（或使用 URL 参数）

3. **进程管理**：
   - 测试过程中可能留下 claude/node 进程
   - 使用 `pkill -9 -f claude` 或任务管理器清理

4. **Go 编译**：
   - 需要 Go 1.26+ 工具链
   - 依赖已缓存（GOMODCACHE）

---

## 八、推荐的接手步骤

### 第一步：验证现有构建
```bash
cd evcod/core && go test ./...
cd evcod_warp && npm test
cd evcod/webui && npm run build
```

### 第二步：修复 Native Agent Controller
1. 清理测试残留
2. 启动 core
3. 启动 webui
4. 创建测试项目
5. 启动 claude
6. **验证 transcript 发现**（查看 console 日志）
7. **验证消息解析**（Chat 面板是否显示消息）

### 第三步：端到端测试
1. Claude 原生界面 + Chat 同步
2. OpenCode TUI + Chat 同步
3. Per-pane 独立切换
4. 多个 Agent 同时运行

### 第四步：编写自动化测试
参考 `evcod_warp/test/` 中的单元测试和 E2E 测试结构

---

## 九、有用的调试命令

```bash
# 查看 claude transcript 目录
ls -la ~/.claude/projects/

# 查看 transcript 内容
tail -c 1000 ~/.claude/projects/<dir>/<uuid>.jsonl | python -m json.tool

# 查看 core 日志
cat evcod/core/.tmp/dev-store.json

# 查看运行中的进程
ps aux | grep claude
netstat -ano | grep :4865

# 清理测试残留
rm -rf ~/.claude/projects/C--sam5440files-code-evcod-all-evcod--tmp-*
rm -rf /c/sam5440files/code/evcod_all/evcod/.tmp/claude-*
```

---

## 十、联系与资源

- **Memory 文件**：`~/.claude/projects/C--sam5440files-code-evcod-all/memory/`
  - `terminal-must-use-go-pty-conpty.md` - ConPTY 修复记录
  - `evcod-per-pane-terminal-chat.md` - Per-pane 切换架构
  - `evcod-opencode-native-tui-intercept.md` - OpenCode 架构

- **参考文档**：
  - `evcod/DOCS/` - 审计报告和修复路线图
  - `参考项目/AionUi-2.1.9/` - AionUi 消息解析参考

- **E2E 测试参考**：
  - `evcod_warp/test/` - 单元测试
  - Browser MCP 测试已在对话中演示

---

**最后更新**：2026-06-06 19:50
**状态**：待接手继续完成 Native Agent Controller 测试 + 全面 E2E 验证
