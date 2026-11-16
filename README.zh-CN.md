# Antigravity Cursor Delegate（`agy-cursor-delegate`）

[English](README.md) | **简体中文**

专为 **Antigravity**（`agy`）打造的原生插件与 stdio MCP 桥接服务：让 **Antigravity** 负责需求拆解、方案规划、`git diff` 审查与独立验收，让 **Cursor CLI Agent**（`cursor-agent` / Composer）通过 Agent Client Protocol（ACP）执行具体编码与多文件修改。

本项目移植自 `cursor-delegate-mcp`（上游源自 [andreilungeanu/cursor-delegate-mcp](https://github.com/andreilungeanu/cursor-delegate-mcp)，保留 MIT 协议与原作者署名），现托管于独立仓库 [liuxiaofengone/agy-cursor-delegate](https://github.com/liuxiaofengone/agy-cursor-delegate)。

## 项目特异性与 Antigravity 适配亮点

- **Antigravity 原生插件结构（`plugins/cursor-delegate/`）**：内置 [plugin.json](plugins/cursor-delegate/plugin.json)、[mcp_config.json](plugins/cursor-delegate/mcp_config.json)（使用 `${PLUGIN_ROOT}/mcp/server.mjs` 并配置 `timeoutSeconds: 21660`）、`assets/` 图标以及适配 Antigravity 工作流的 [SKILL.md](plugins/cursor-delegate/skills/cursor-delegate/SKILL.md) 与完整参数手册 [reference.md](plugins/cursor-delegate/skills/cursor-delegate/reference.md)。
- **双入口零依赖打包**：[build-plugin.mjs](scripts/build-plugin.mjs) 使用 `esbuild` 同时打包 `src/server.js` → `plugins/cursor-delegate/mcp/server.mjs` 与持久后台子进程 `src/job-runner.js` → `plugins/cursor-delegate/mcp/job-runner.mjs`。两个产物均直接纳入 Git 跟踪，用户安装插件后无需联网执行 `npm install` 即可开箱使用。`src/job-tools.js`（`resolveRunnerPath`）与 `src/version.js`（`readVersionFromModuleUrl`）同时兼容源码运行（`src/` + `package.json`）与插件打包运行（`mcp/` + `plugin.json`）。
- **工具预加载/懒加载分层与 Gemini Schema 兼容**：
  - 在 [mcp_config.json](plugins/cursor-delegate/mcp_config.json) 中，仅将只读检查与诊断工具（`status`、`result`、`doctor`）设为 `"eager": true`；
  - 将委派与生命周期控制工具（`delegate`、`start`、`wait`、`cancel`、`jobs`、`archive`、`purge`）保留为懒加载，按需通过 `call_mcp_tool` 调用，避免被 Antigravity 宿主的工具过滤机制丢弃；
  - 在 [src/job-contract.js](src/job-contract.js) 中将 `wait.afterRevision` 上限约束在 32 位有符号整型范围内（`2_147_483_647`），满足 Gemini 工具 Schema 校验要求。
- **同步委派 + 持久后台任务双模式**：
  - 默认 `delegate`：同步执行 ACP 回合，桥接层硬超时上限为 6 小时（`mcp_config.json` 设置 `timeoutSeconds: 21660` 预留 60 秒余量）。
  - 持久后台 `start` → `status` / `wait` → `result`：派生独立的 `job-runner.mjs` 进程（`continuesAfterHostExit: true`），宿主退出或长任务超时后仍可继续运行；任务状态持久化在 `%LOCALAPPDATA%\cursor-delegate-mcp\jobs`（Windows）或 `$XDG_STATE_HOME/cursor-delegate-mcp/jobs` / `~/.local/state/cursor-delegate-mcp/jobs`（POSIX），支持通过 `CURSOR_DELEGATE_STATE_DIR` 覆盖，并可通过 `archive` / `purge`（需 `confirm: true`）归档或清理。
- **严格的委派边界**：请求 Cursor 委派时，必须通过 `cursor-delegate` MCP 工具调用，严禁通过 `run_command` 直接执行 `cursor-agent`，也严禁使用 `invoke_subagent` 或 `swarm` 替代。由于 ACP 会在 `agent` / `plan` / `ask` 模式下自动批准权限请求，每次运行后必须独立检查 `git status`、`git diff` 并运行测试验证。
- **零第三方依赖的独立插件校验器**：[validate-plugin.mjs](scripts/validate-plugin.mjs) 仅依赖 Node >= 20，校验清单字段、SemVer、UTF-8 BOM、`${PLUGIN_ROOT}` 相对路径、软链接/目录联接越界、本机用户路径泄露（`/Users/`、`C:\Users\`）以及伴生 `job-runner.mjs` 产物完整性。

## 环境要求

- Node.js >= 20
- 支持插件的 Antigravity（`agy` CLI）
- 已安装并登录的 [Cursor CLI](https://cursor.com/docs/cli/overview)（运行 `cursor-agent --version` 与 `cursor-agent login` 确认）

## 快速安装

```powershell
git clone https://github.com/liuxiaofengone/agy-cursor-delegate.git
Set-Location agy-cursor-delegate
agy plugin validate ./plugins/cursor-delegate --strict
agy plugin install ./plugins/cursor-delegate
agy plugin list --json
```

> **Windows 目录联接（junction）说明**：如果仓库位于目录联接下导致 `agy plugin install` 报路径或重命名错误，可直接将 `plugins/cursor-delegate` 复制到 `~/.gemini/config/plugins/cursor-delegate`，并运行 `agy plugin validate ~/.gemini/config/plugins/cursor-delegate --strict` 确认。

安装或更新 `mcp_config.json` 后，请刷新 MCP 服务（或重启 Antigravity）并开启**新的 Antigravity 对话**以重载工具 Schema，随后运行一次 `doctor({ deep: true })` 核实 `cursor-agent` 版本、ACP 握手与可用模型。

## 开发与验证

修改 `src/`、插件清单或技能文档后，请执行以下全套验证：

```powershell
npm install
npm run build:plugin
npm test
npm run typecheck
npm run validate:plugin
agy plugin validate ./plugins/cursor-delegate --strict
```

## 目录结构

- `src/` — MCP 服务端、ACP 客户端、同步 `delegate`、持久任务 `job-runner` / `job-store` / `job-locks`、执行预算观测器与 `doctor` 诊断
- `plugins/cursor-delegate/` — 可直接分发的 Antigravity 插件目录（`plugin.json`、`mcp_config.json`、`assets/`、`mcp/server.mjs`、`mcp/job-runner.mjs`、`skills/cursor-delegate/`）
- `scripts/` — 双入口打包脚本（[build-plugin.mjs](scripts/build-plugin.mjs)）、测试运行器（[run-tests.mjs](scripts/run-tests.mjs)）与插件校验器（[validate-plugin.mjs](scripts/validate-plugin.mjs)）
- `test/` — 单元测试、集成测试、Schema 兼容性测试与 Antigravity 插件契约测试
