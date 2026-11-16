# Antigravity Cursor Delegate

**English** | [简体中文](README.zh-CN.md)

Local Antigravity (`agy`) plugin and MCP bridge for delegating coding tasks to Cursor's CLI agent (`cursor-agent`) over the Agent Client Protocol (ACP), while Antigravity retains spec, planning, review, and independent verification.

Ported from [cursor-delegate-mcp](https://github.com/liuxiaofengone/cursor-delegate-mcp) (originally [andreilungeanu/cursor-delegate-mcp](https://github.com/andreilungeanu/cursor-delegate-mcp), retaining the MIT license and upstream attribution), this repository packages a zero-install dual-entry bundle (`plugins/cursor-delegate/mcp/server.mjs` + `plugins/cursor-delegate/mcp/job-runner.mjs`), Antigravity native `plugin.json` & `mcp_config.json`, an Antigravity-adapted `cursor-delegate` skill, and a cross-platform Node plugin validator.

## Prerequisites

- Node.js >= 20
- Antigravity (`agy` CLI)
- [Cursor CLI](https://cursor.com/docs/cli/overview) installed and logged in (`cursor-agent login`)

## Install From Git

```powershell
git clone https://github.com/liuxiaofengone/agy-cursor-delegate-mcp.git
Set-Location agy-cursor-delegate-mcp
agy plugin validate ./plugins/cursor-delegate --strict
agy plugin install ./plugins/cursor-delegate
agy plugin list --json
```

> **Windows directory junction note:** If the repository checkout sits under a directory junction (causing `agy plugin install` to fail with rename/path errors), copy `plugins/cursor-delegate` directly to `~/.gemini/config/plugins/cursor-delegate`.

Open a new Antigravity chat after installation so Antigravity refreshes the skill and MCP tool list, then run `doctor({ deep: true })` to verify the ACP handshake.

## Development

```powershell
npm install
npm run build:plugin
npm test
npm run typecheck
npm run validate:plugin
agy plugin validate ./plugins/cursor-delegate --strict
```

Both `plugins/cursor-delegate/mcp/server.mjs` and `plugins/cursor-delegate/mcp/job-runner.mjs` are tracked build outputs so first-time users can install without running `npm install` or `esbuild`.
