# Antigravity Cursor Delegate（中文说明）

[English](README.md) | **简体中文**

让 **Antigravity** 负责需求理解、规划、代码审查与独立验收，让 **Cursor CLI Agent**（`cursor-agent` / Composer）通过 ACP 协议执行具体编码与多文件修改。

本项目移植自 [cursor-delegate-mcp](https://github.com/liuxiaofengone/cursor-delegate-mcp)（上游源自 [andreilungeanu/cursor-delegate-mcp](https://github.com/andreilungeanu/cursor-delegate-mcp)，保留 MIT 协议与原作者署名），针对 **Antigravity**（`agy`）完成了以下适配：

- **Antigravity 原生插件结构**：提供 [plugin.json](plugins/cursor-delegate/plugin.json)、[mcp_config.json](plugins/cursor-delegate/mcp_config.json)（`${PLUGIN_ROOT}/mcp/server.mjs`、`timeoutSeconds: 21660`）与 [SKILL.md](plugins/cursor-delegate/skills/cursor-delegate/SKILL.md)。
- **双入口零依赖打包**：使用 `esbuild` 同时打包 `mcp/server.mjs` 与持久后台子进程 `mcp/job-runner.mjs`，首次安装无需联网运行 `npm install`，离线开箱即用。
- **工具预加载与懒加载平衡**：只读状态与诊断工具（`status`、`result`、`doctor`）标记 `"eager": true` 开箱直连，委派与生命周期控制工具（`delegate`、`start`、`wait`、`cancel`、`jobs`、`archive`、`purge`）以懒加载方式按需通过 `call_mcp_tool` 调用，兼容 Antigravity 宿主工具过滤机制。
- **仓库内独立校验**：提供 Node >= 20 的 [validate-plugin.mjs](scripts/validate-plugin.mjs) 与全套集成测试。

## 快速安装

### 环境要求

- Node.js >= 20
- 支持插件的 Antigravity（`agy` CLI）
- 已安装并登录的 Cursor CLI（运行 `cursor-agent --version` 与 `cursor-agent login` 确认）

### Windows PowerShell / macOS / Linux

```powershell
git clone https://github.com/liuxiaofengone/agy-cursor-delegate-mcp.git
Set-Location agy-cursor-delegate-mcp
agy plugin validate ./plugins/cursor-delegate --strict
agy plugin install ./plugins/cursor-delegate
agy plugin list --json
```

> **Windows 目录联接（junction）说明**：如果仓库位于目录联接下导致 `agy plugin install` 报路径或重命名错误，可直接将 `plugins/cursor-delegate` 复制到 `~/.gemini/config/plugins/cursor-delegate`。

安装完成后打开一个新的 Antigravity 对话，运行一次 `doctor`（建议传 `deep: true`）核实 `cursor-agent` 版本、ACP 握手和可用模型。

## 开发与重新构建

修改 `src/` 后，重新打包并验证插件：

```powershell
npm install
npm run build:plugin
npm test
npm run typecheck
npm run validate:plugin
agy plugin validate ./plugins/cursor-delegate --strict
```
