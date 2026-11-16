# Antigravity Cursor Delegate 移植验收记录（2026-11-16）

## 1. 构建与静态校验

- `npm run typecheck` (`tsc -p tsconfig.json`): 通过（exit 0）
- `npm run build:plugin` (`node scripts/build-plugin.mjs`): 通过，生成双入口 bundle：
  - `plugins/cursor-delegate/mcp/server.mjs`
  - `plugins/cursor-delegate/mcp/job-runner.mjs`
- `npm run validate:plugin` (`node scripts/validate-plugin.mjs plugins/cursor-delegate`): 通过（`plugin validation passed`）
- `agy plugin validate ./plugins/cursor-delegate --strict --json`: 通过（`mcpServers: 1`, `skills: 1`, `findings: []`）
- `npm test` (`node scripts/run-tests.mjs`): 371 项用例，366 通过、0 失败、5 跳过（POSIX 专属信号/权限用例在 Windows 下按上游预期跳过）

## 2. 本机插件安装实测

- 执行 `agy plugin install ./plugins/cursor-delegate` 时触发 Windows 路径/联接复制报错：`Error: failed to copy plugin: The system cannot find the path specified.`（exit 1）。
- 按文档回退方案将 `plugins/cursor-delegate` 直接复制到 `C:\Users\liuxi\.gemini\config\plugins\cursor-delegate` 后：
  - `agy plugin validate C:\Users\liuxi\.gemini\config\plugins\cursor-delegate --strict --json`: 通过（`findings: []`）
  - `agy plugin list --json`: 显示 `cursor-delegate` 已启用（`enabled: true`, `version: "2.8.2"`, `skills: ["cursor-delegate"]`, `mcpServers: ["cursor-delegate"]`）

## 3. 已安装插件真实 MCP/ACP 端到端链路实测

通过标准 `StdioClientTransport` 直接拉起已安装目录中的 `C:\Users\liuxi\.gemini\config\plugins\cursor-delegate\mcp\server.mjs`（不依赖仓库 `node_modules` 或 `package.json`）：

- **工具与 Zod v4 Schema 注册**：`listTools` 成功返回全部 10 个工具（`delegate`, `start`, `status`, `wait`, `result`, `jobs`, `archive`, `purge`, `cancel`, `doctor`），全部包含有效 `type: "object"` 与 `properties`。
- **`doctor({ deep: true })`**：`pluginVersion: "2.8.2"`, `agentFound: true`, `agentVersion: "2026.10.22-27dcf5f"`, `handshakeOk: true`, `models: ["grok-4.7", "grok-4.6", "composer-2.5", "grok-4.5"]`。
- **同步 `delegate`（`mode: "ask"`）**：成功创建并完成 ACP 会话（`sessionId: 6c0e8486-9d55-4ce1-a28f-dffe738da3bf`）。
- **持久后台 `start -> wait -> result -> archive -> purge`**：成功派生独立 `mcp/job-runner.mjs` 子进程并完成状态流转（`jobId: 72fbf233-fbf6-4f55-8d92-e4dd0d497931`, `terminalStatus: "succeeded"`, `resultStatus: "succeeded"`, `purged: true`）。
- **网络环境备注**：上述两次真实 `cursor-agent` prompt 请求在桥接与 ACP 链路层均正常闭环，Cursor 远端模型接口在当前无代理环境下返回了底层 TLS 断连提示：`Error: RetriableError: [aborted] Client network socket disconnected before secure TLS connection was established`。

## 4. 整分支审查发现与修复记录

- 独立审查发现：在 Antigravity 宿主中，`delegate`、`start`、`wait`、`cancel` 在标记 `"eager": true` 时被宿主过滤未启用，且 `wait.afterRevision` 默认导出 `maximum: 9007199254740991` 超出 32 位整型范围。
- 已修复：
  1. 在 `src/job-contract.js` 为 `waitInputSchema.afterRevision` 增加 `.max(2_147_483_647)`。
  2. 在 `plugins/cursor-delegate/mcp_config.json` 仅保留已验证的只读工具（`status`、`result`、`doctor`）为 `eager: true`，将 `delegate`、`start`、`wait`、`cancel` 移至懒加载池（`call_mcp_tool`），同步更新 `SKILL.md`、`README.zh-CN.md` 并重新打包覆盖安装到 `C:\Users\liuxi\.gemini\config\plugins\cursor-delegate`。

## 5. 需在新 Antigravity 对话中确认的宿主侧项

由于 Antigravity 运行中的语言服务仅在刷新 MCP 服务或重启后重新读取 `mcp_config.json`，请在刷新 MCP 服务并开启**新的 Antigravity 对话**后确认：

1. Antigravity 宿主是否已同时列出 Eager 工具（`status`、`result`、`doctor`）与 Lazy 工具（`delegate`、`start`、`wait`、`cancel`、`jobs`、`archive`、`purge`），并可通过 `call_mcp_tool` 正常调用 `delegate`。
2. Antigravity 宿主实际执行的单次工具调用超时上限（`mcp_config.json` 已配置 `timeoutSeconds: 21660`；若宿主仍提前截断，请改用 `start -> wait -> result` 持久链路）。
3. 在具备正常 Cursor API 网络/代理环境的会话中执行一次真实代码修改委派并核对 `git diff`。
