# Repository Guidelines

## Overview

`agy-cursor-delegate-mcp` is an Antigravity (`agy`) plugin and stdio MCP bridge that delegates coding tasks to Cursor's CLI agent (`cursor-agent`) over ACP.

## Verification Commands

Run these after modifying source, bundle, skill, or manifest files:

```powershell
npm run build:plugin
npm test
npm run typecheck
npm run validate:plugin
agy plugin validate ./plugins/cursor-delegate --strict
```

## Key Implementation Notes

- **Dual-entry bundle**: `scripts/build-plugin.mjs` produces both `plugins/cursor-delegate/mcp/server.mjs` and `plugins/cursor-delegate/mcp/job-runner.mjs`. Keep both tracked in Git so plugin installation works without `npm install`.
- **Relative resolution**: `src/job-tools.js` (`resolveRunnerPath`) and `src/version.js` (`readVersionFromModuleUrl`) must support both `src/` source execution (`job-runner.js`, `../package.json`) and bundled `plugins/cursor-delegate/mcp/` execution (`job-runner.mjs`, `../plugin.json`).
- **Antigravity delegation boundaries**: When using the installed `cursor-delegate` plugin, Antigravity owns planning, review, and verification; Cursor owns execution via the MCP tools. Never shell out to `cursor-agent` directly or substitute `invoke_subagent` / `swarm` when Cursor delegation is requested.
