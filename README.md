# Antigravity Grok Delegate (`agy-grok-delegate-mcp`)

**English** | [简体中文](README.zh-CN.md)

An Antigravity (`agy`) plugin and stdio MCP bridge that delegates multi-file coding tasks to the Grok Build TUI agent (`grok agent stdio`, formerly Cursor CLI) over the Agent Client Protocol (ACP), while Antigravity retains specification, planning, `git diff` review, and independent verification.

Ported from `cursor-delegate-mcp` (originally [andreilungeanu/cursor-delegate-mcp](https://github.com/andreilungeanu/cursor-delegate-mcp), retaining the MIT license and upstream attribution) specifically for **Antigravity** (`https://github.com/liuxiaofengone/agy-grok-delegate-mcp`).

## Antigravity-Specific Design

- **Native Antigravity plugin package (`plugins/grok-delegate/`)**: Ships [plugin.json](plugins/grok-delegate/plugin.json), [mcp_config.json](plugins/grok-delegate/mcp_config.json) (`${PLUGIN_ROOT}/mcp/server.mjs`, `timeoutSeconds: 21660`), plugin icons under `plugins/grok-delegate/assets/`, and an Antigravity-adapted [grok-delegate skill](plugins/grok-delegate/skills/grok-delegate/SKILL.md) with full [reference](plugins/grok-delegate/skills/grok-delegate/reference.md).
- **Zero-install dual-entry `esbuild` bundle**: [build-plugin.mjs](scripts/build-plugin.mjs) compiles both `src/server.js` → `plugins/grok-delegate/mcp/server.mjs` and `src/job-runner.js` → `plugins/grok-delegate/mcp/job-runner.mjs`. Both `.mjs` outputs are tracked in Git so users can install and run the plugin offline without `npm install`. `resolveRunnerPath` ([src/job-tools.js](src/job-tools.js)) and `readVersionFromModuleUrl` ([src/version.js](src/version.js)) support both source checkouts (`src/` + `package.json`) and bundled installs (`mcp/` + `plugin.json`).
- **Lazy tool loading & Gemini schema compatibility**: All 10 tools (`status`, `result`, `doctor`, `delegate`, `start`, `wait`, `cancel`, `jobs`, `archive`, `purge`) are lazy-loaded via `call_mcp_tool` ([mcp_config.json](plugins/grok-delegate/mcp_config.json) intentionally avoids `"eager": true` so Antigravity does not drop tools from the enabled set). Integer bounds such as `wait.afterRevision` are capped at `2_147_483_647` ([src/job-contract.js](src/job-contract.js)) to satisfy Gemini 32-bit integer schema validation.
- **Synchronous + durable detached execution**:
  - Default `delegate`: synchronous ACP turn with a 6-hour hard cap (`timeoutSeconds: 21660` in `mcp_config.json` gives the host 60s margin).
  - Detached `start` → `status` / `wait` → `result`: spawns an independent `job-runner.mjs` process (`continuesAfterHostExit: true`), persisted under `%LOCALAPPDATA%\grok-delegate-mcp\jobs` on Windows or `$XDG_STATE_HOME/grok-delegate-mcp/jobs` (`~/.local/state/grok-delegate-mcp/jobs`) on POSIX (overridable via `GROK_DELEGATE_STATE_DIR`). Use `archive` / `purge` (`confirm: true`) to manage terminal records.
- **Strict delegation boundaries**: Antigravity owns planning, review, and verification; Grok Build owns execution through MCP tools (`agent`, `plan`, or `ask` modes, plus `executionBudget` limits). Never shell out to `grok` directly or substitute `invoke_subagent` / `swarm` when Grok Build delegation is requested. Always inspect `git status` and `git diff` independently—ACP auto-approves requested permissions across all modes.
- **Portable zero-dependency validator**: [validate-plugin.mjs](scripts/validate-plugin.mjs) runs on Node >= 20 without third-party dependencies to verify JSON/UTF-8 BOM hygiene, semver, `${PLUGIN_ROOT}` relative paths, symlink/junction escapes, no leaked machine-specific paths (`/Users/` or `C:\Users\`), and the sibling `job-runner.mjs` bundle.

## Prerequisites

> [!IMPORTANT]
> Only **Grok Build 2.x** (unified channel) is supported. Delegation to legacy Grok Build 1.x or the old `cursor-agent` CLI is not supported.


- Node.js >= 20
- Antigravity (`agy` CLI)
- [Grok Build TUI](https://grok.com/news/cursor-is-now-grok-build) 2.x (unified channel) installed and authenticated:
  `irm https://x.ai/cli/install.ps1 | iex`, then `grok update --channel unified`, `grok login`, and check with `grok whoami` / `grok models`

## Install From Git

```powershell
git clone https://github.com/liuxiaofengone/agy-grok-delegate-mcp.git
Set-Location agy-grok-delegate-mcp
agy plugin validate ./plugins/grok-delegate --strict
agy plugin install ./plugins/grok-delegate
agy plugin list --json
```

> **Windows directory junction note:** If the repository checkout sits under a directory junction (causing `agy plugin install` to fail with rename or path errors), copy `plugins/grok-delegate` directly to `~/.gemini/config/plugins/grok-delegate` and verify with `agy plugin validate ~/.gemini/config/plugins/grok-delegate --strict`.

After installing or updating `mcp_config.json`, refresh MCP servers (or restart Antigravity) and open a **new Antigravity chat** so the host reloads the tool schemas, then run `doctor({ deep: true })` to verify the ACP handshake, `grok` version, and available models.

## Development & Verification

```powershell
npm install
npm run build:plugin
npm test
npm run typecheck
npm run validate:plugin
agy plugin validate ./plugins/grok-delegate --strict
```

## Project Layout

- `src/` — MCP server, ACP client, synchronous `delegate`, durable `job-runner` / `job-store` / `job-locks`, `execution-observer`, and `doctor` diagnostics
- `plugins/grok-delegate/` — Distributable Antigravity plugin (`plugin.json`, `mcp_config.json`, `assets/`, `mcp/server.mjs`, `mcp/job-runner.mjs`, `skills/grok-delegate/`)
- `scripts/` — Dual-entry bundler ([build-plugin.mjs](scripts/build-plugin.mjs)), test runner ([run-tests.mjs](scripts/run-tests.mjs)), and plugin validator ([validate-plugin.mjs](scripts/validate-plugin.mjs))
- `test/` — Unit, integration, schema compatibility, and Antigravity plugin contract tests
