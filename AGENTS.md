# Repository Guidelines

## Overview

`agy-grok-delegate-mcp` is an Antigravity (`agy`) plugin and stdio MCP bridge that delegates coding tasks to the Grok Build TUI agent (`grok agent stdio`) over ACP.

## Verification Commands

Run these after modifying source, bundle, skill, or manifest files:

```powershell
npm run build:plugin
npm test
npm run typecheck
npm run validate:plugin
agy plugin validate ./plugins/grok-delegate --strict
```

## Key Implementation Notes

- **Dual-entry bundle**: `scripts/build-plugin.mjs` produces both `plugins/grok-delegate/mcp/server.mjs` and `plugins/grok-delegate/mcp/job-runner.mjs`. Keep both tracked in Git so plugin installation works without `npm install`.
- **Relative resolution**: `src/job-tools.js` (`resolveRunnerPath`) and `src/version.js` (`readVersionFromModuleUrl`) must support both `src/` source execution (`job-runner.js`, `../package.json`) and bundled `plugins/grok-delegate/mcp/` execution (`job-runner.mjs`, `../plugin.json`).
- **Antigravity delegation boundaries**: When using the installed `grok-delegate` plugin, Antigravity owns planning, review, and verification; Grok Build owns execution via the MCP tools. Never shell out to `grok` directly or substitute `invoke_subagent` / `swarm` when Grok Build delegation is requested.
