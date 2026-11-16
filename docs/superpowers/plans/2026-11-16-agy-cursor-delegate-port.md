# Antigravity Cursor Delegate 移植实现计划

> **面向 AI 代理的工作者：** 必需子技能：使用 `subagent-driven-development`（推荐）或 `executing-plans` 逐任务实现此计划。步骤使用复选框（`- [ ]`）语法来跟踪进度。

**目标：** 将 `cursor-delegate-mcp`（v2.8.2）移植为原生 Antigravity（`agy`）插件 `agy-cursor-delegate-mcp`，使 Antigravity 能通过标准 `stdio` MCP 工具将编码任务委派给本机 `cursor-agent`（ACP），并支持零运行时 `npm install` 的开箱即用安装。

**架构：** 保留 `cursor-delegate-mcp` 的核心 MCP 服务、ACP 客户端及持久化任务存储/生命周期逻辑；通过 `esbuild` 将服务端与独立后台子进程打包为双入口产物（`plugins/cursor-delegate/mcp/server.mjs` 与 `plugins/cursor-delegate/mcp/job-runner.mjs`），并按 Antigravity 规范提供 `plugin.json`、`mcp_config.json`（含 `eager` 工具声明与 `${PLUGIN_ROOT}` 路径）及 `skills/cursor-delegate/SKILL.md`。

**技术栈：** Node.js >= 20（ESM）、`@modelcontextprotocol/sdk` (`^1.23.0`)、`zod` (`^4.6.5`)、`esbuild`、TypeScript `checkJs`（仅类型检查）、`node --test`、Antigravity CLI（`agy plugin`）。

**规格：** 基于本会话可行性分析与基线探测结果：
- 源仓库：`c:\Developer\Personal\cursor-delegate-mcp\upstream`（`v2.8.2`）
- 参考架构：`c:\Developer\Personal\agy-kimi-bridge`（`kimi-delegate` v0.3.0）
- 第 1 步基线实测（已完成）：`cursor-agent 2026.10.22-27dcf5f` + `node v26.13.1` 在 `win32/arm64` 下 `runDoctor({ deep: true })` 握手成功（`protocolVersion: 1`, `loadSession: true`, `currentModel: "composer-2.5"`, `modes: ["agent", "plan", "ask"]`）；上游基线单测共 374 项（368 通过、5 跳过、1 失败：`test/execution-guardrails.test.js:135` 断言 `outcome.completion` 为 `'completed'` 实得 `'partial'`，需在 Task 1 排查并确认根因）。

## 全局约束

- **Node 版本下限**：`node >= 20`，ESM（`"type": "module"`）。
- **零外部安装依赖**：插件产物 `plugins/cursor-delegate/` 必须自包含可运行 bundle，不依赖 `.claude-plugin/hooks.json` 或运行时 `npm install`。
- **双入口子进程约束**：`start` 工具会通过 `process.execPath` 派生独立持久任务进程（原 `src/job-tools.js` 硬编码 `./job-runner.js`）；打包后必须能正确定位同级 `job-runner.mjs`，且从源码运行测试时仍能定位 `src/job-runner.js`。
- **Antigravity 插件规范**：所有路径必须为插件根目录相对路径（`${PLUGIN_ROOT}/...`）；`mcp_config.json` 中不得写入硬编码用户目录路径或凭据/Token；核心工具标记 `"eager": true`；需通过 `node scripts/validate-plugin.mjs plugins/cursor-delegate` 与 `agy plugin validate ./plugins/cursor-delegate --strict`。
- **Windows / ARM64 兼容**：保留 `src/spawn.js` 中的 PowerShell `-EncodedCommand`（`shell: false, windowsHide: true`）与 `MSYSTEM`/`SHELL` 剥离逻辑；文档需说明 Windows 目录联接（junction）下 `agy plugin install` 失败时的手动复制回退路径。
- **不破坏上游核心协议**：保持 10 个 MCP 工具（`delegate`, `start`, `status`, `wait`, `result`, `jobs`, `archive`, `purge`, `cancel`, `doctor`）的输入/输出 JSON 契约不变，并完整保留原作者 MIT 许可与署名。

## 审查重点（Review Focus）

1. **打包后 `start` 找不到 `job-runner` 子进程**：单文件打包或错误路径解析会导致 `RUNNER_PATH` 指向不存在的 `.js` 文件并报 `spawn-failed`；在 **Task 2** 中通过针对打包产物的真实子进程冒烟测试钉死。
2. **基线单测 `execution-guardrails.test.js:135` 在并发/Windows 下失败**：`outcome.completion` 返回 `'partial'` 而非 `'completed'` 可能是源码 bug 或测试竞态；在 **Task 1** 中先单独复现、定位原因并确保全套测试稳定全绿再继续移植。
3. **Antigravity `mcp_config.json` 超时与工具 Schema 兼容性（`zod v4` + `timeoutSeconds: 21660`）**：`agy` 校验器或宿主运行时可能对 `timeoutSeconds` 数值范围或 `zod v4` 导出的 JSON Schema 有特殊限制；在 **Task 3** 校验阶段与 **Task 5** 宿主联调阶段验证，并在 **Task 4** 的 `SKILL.md` 中提供兜底切换到 `start`/`wait`/`result` 的策略。
4. **插件目录逃逸与本机路径泄露**：`assets/`、`mcp/`、`skills/` 中若混入绝对路径、符号链接逃逸或未追踪构建产物，会导致分发失败；在 **Task 3** 的 `scripts/validate-plugin.mjs` 负向测试中覆盖。
5. **Skill 边界失守（绕过 MCP 或使用原生子代理替代）**：若 `SKILL.md` 仍沿用 Claude/Codex 术语，Antigravity 可能错误调用 `run_command` 跑 `cursor-agent` 或调用 `invoke_subagent`/`swarm` 替代 Cursor；在 **Task 4** 的文档契约测试中覆盖对应禁令关键词。

---

### 任务 1：初始化仓库骨架并建立干净的测试/类型检查基线

**文件：**
- 创建：`c:\Developer\Personal\agy-cursor-delegate-mcp\.gitignore`
- 创建：`c:\Developer\Personal\agy-cursor-delegate-mcp\package.json`
- 创建：`c:\Developer\Personal\agy-cursor-delegate-mcp\tsconfig.json`
- 创建：`c:\Developer\Personal\agy-cursor-delegate-mcp\LICENSE`
- 导入：`src/*.js` 与 `test/*.test.js`（排除仅针对 Claude/Codex/Copilot 市场清单的 `test/plugin-manifests.test.js` 与 `test/version-sync.test.js`，后续由 Antigravity 版清单测试替代）
- 修复或确认：`test/execution-guardrails.test.js:135`

- [ ] **步骤 1：初始化 Git 仓库并导入上游核心源码与测试**

在 `c:\Developer\Personal\agy-cursor-delegate-mcp` 执行 `git init`；从 `c:\Developer\Personal\cursor-delegate-mcp\upstream` 复制 `LICENSE`、`tsconfig.json`、`src/`、`test/`（先排除 `plugin-manifests.test.js` 与 `version-sync.test.js`，或保留为待替换）及 `scripts/run-tests.mjs`。

- [ ] **步骤 2：创建 `.gitignore` 与 `package.json`**

`.gitignore` 忽略 `node_modules/`、`.worktrees/`、`*.log`；`package.json` 保留 `"type": "module"`、`engines.node: ">=20"`、运行时依赖 `@modelcontextprotocol/sdk` 与 `zod`，新增开发依赖 `esbuild` 与 `typescript`/`@types/node`，并定义脚本：
- `"test": "node scripts/run-tests.mjs"`
- `"typecheck": "tsc -p tsconfig.json"`
- `"build:plugin": "node scripts/build-plugin.mjs"`（将在 Task 2 创建）
- `"validate:plugin": "node scripts/validate-plugin.mjs plugins/cursor-delegate"`（将在 Task 3 创建）

- [ ] **步骤 3：安装依赖并复现 `execution-guardrails.test.js:135` 基线问题**

运行：`npm install` 与 `node --test test/execution-guardrails.test.js`
预期：观察第 135 行失败在单独执行与全量执行下是必现还是竞态。

- [ ] **步骤 4：定位并修复 `execution-guardrails.test.js:135` 失败原因（若有源码竞态则同步修复并补充归因注释）**

读取 `src/job-runner.js` 与 `src/execution-observer.js` 中计算 `completion` 与 `execution` 的逻辑，确认 `'partial'` vs `'completed'` 原因并修复后运行全量测试。

- [ ] **步骤 5：验证基线全绿与类型检查通过**

运行：`npm test && npm run typecheck`
预期：测试全部通过（0 failed），`tsc -p tsconfig.json` 退出码 0。

- [ ] **步骤 6：Commit**

```bash
git add .gitignore LICENSE package.json package-lock.json tsconfig.json scripts/run-tests.mjs src test
git commit -m "chore: import cursor-delegate-mcp core and stabilize test baseline"
```

---

### 任务 2：适配 `RUNNER_PATH` 解析并实现双入口 `esbuild` 插件打包

**文件：**
- 修改：`src/job-tools.js:34`（导出 `resolveRunnerPath(metaUrl, existsFn)` 并用于 `RUNNER_PATH`）
- 创建：`scripts/build-plugin.mjs`
- 创建：`test/bundled-runner-spawn.test.js`
- 生成：`plugins/cursor-delegate/mcp/server.mjs`、`plugins/cursor-delegate/mcp/job-runner.mjs`

- [ ] **步骤 1：编写失败的测试 `test/bundled-runner-spawn.test.js`**

```js
// 1) test("resolveRunnerPath prefers sibling job-runner.mjs when job-runner.js is absent")
//    断言在仅存在 job-runner.mjs 的临时目录中返回 job-runner.mjs，在源码目录返回 job-runner.js。
// 2) test("bundled server.mjs exposes MCP tools and bundled job-runner.mjs runs standalone")
//    断言构建产物 plugins/cursor-delegate/mcp/server.mjs --version 返回 package.json 版本，
//    且 startPersistentJob 在产物上下文中指向存在的 job-runner.mjs。
```

- [ ] **步骤 2：运行测试验证失败**

运行：`node --test test/bundled-runner-spawn.test.js`
预期：FAIL，报错 `resolveRunnerPath` 未导出且打包脚本/产物不存在。

- [ ] **步骤 3：实现 `resolveRunnerPath` 与 `scripts/build-plugin.mjs`**

- 在 `src/job-tools.js` 中实现并导出 `resolveRunnerPath(metaUrl = import.meta.url, existsFn = existsSync)`：优先查找同目录 `job-runner.js`，若不存在则回退到同目录 `job-runner.mjs`，均不存在则抛出明确带 `reason: "runner-not-found"` 的错误（或保留默认路径供后续 `spawn` 报错）。
- 创建 `scripts/build-plugin.mjs`，使用 `esbuild` 的 JS API 将 `src/server.js` 与 `src/job-runner.js` 分别打包为 ESM bundle（`platform: "node"`, `format: "esm"`, `target: "node20"`, `banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" }` 以兼容可能出现的 CJS 动态 require）：
  - `plugins/cursor-delegate/mcp/server.mjs`
  - `plugins/cursor-delegate/mcp/job-runner.mjs`

- [ ] **步骤 4：运行构建与测试验证通过**

运行：`npm run build:plugin && node --test test/bundled-runner-spawn.test.js && npm test`
预期：PASS，且产物中无任何绝对用户路径。

- [ ] **步骤 5：Commit**

```bash
git add src/job-tools.js scripts/build-plugin.mjs test/bundled-runner-spawn.test.js plugins/cursor-delegate/mcp
git commit -m "feat: add dual-entry esbuild bundle for server and job-runner"
```

---

### 任务 3：创建 Antigravity 插件清单、MCP 配置与离线校验器

**文件：**
- 创建：`plugins/cursor-delegate/plugin.json`
- 创建：`plugins/cursor-delegate/mcp_config.json`
- 导入：`plugins/cursor-delegate/assets/logo-light.png`、`plugins/cursor-delegate/assets/logo-dark.png`（从上游 `assets/` 复制）
- 创建：`scripts/validate-plugin.mjs`（参考 `agy-kimi-bridge/scripts/validate-plugin.mjs`，扩展支持校验 `server.mjs` 与 `job-runner.mjs` 均存在、禁止 `${CLAUDE_PLUGIN_ROOT}` 残留、校验 `logo` 资源在插件根内）
- 创建：`test/antigravity-plugin.test.js`

- [ ] **步骤 1：编写失败的校验器与插件契约测试 `test/antigravity-plugin.test.js`**

```js
// 覆盖 5 个核心断言：
// 1) plugins/cursor-delegate 通过 scripts/validate-plugin.mjs（exitCode === 0）
// 2) 负向夹具：缺少 mcp/job-runner.mjs 时校验失败
// 3) 负向夹具：出现 ${CLAUDE_PLUGIN_ROOT} 或本机 /Users/、C:\Users\ 路径时校验失败
// 4) 负向夹具：skill 目录软链/目录逃逸到插件根外时校验失败
// 5) mcp_config.json 配置 command: "node"、args: ["${PLUGIN_ROOT}/mcp/server.mjs"]、
//    tools 中 7 个核心工具（delegate, start, status, wait, result, cancel, doctor）均为 eager: true
```

- [ ] **步骤 2：运行测试验证失败**

运行：`node --test test/antigravity-plugin.test.js`
预期：FAIL，缺少 `scripts/validate-plugin.mjs` 与插件清单文件。

- [ ] **步骤 3：创建 `plugin.json`、`mcp_config.json`、`assets/` 与 `scripts/validate-plugin.mjs`**

- `plugins/cursor-delegate/plugin.json`：
  - `name`: `"cursor-delegate"`
  - `displayName`: `"Cursor Delegate"`
  - `version`: `"2.8.2"`（与 `package.json` 同步）
  - `logo`: `"assets/logo-light.png"`
  - `suggestedPrompts`: 中文/英文示例提示词
- `plugins/cursor-delegate/mcp_config.json`：
  - `command`: `"node"`, `args`: `["${PLUGIN_ROOT}/mcp/server.mjs"]`, `cwd`: `"${PLUGIN_ROOT}"`
  - `timeoutSeconds`: `21660`（Task 5 将实测确认 `agy` 是否接受 21660；如受限再调整）
  - `tools`: 显式标记 `delegate`, `start`, `status`, `wait`, `result`, `cancel`, `doctor` 为 `{"eager": true}`
- `plugins/cursor-delegate/skills/cursor-delegate/SKILL.md`：创建带合法 YAML frontmatter（`name: cursor-delegate`）的最小占位文件，确保插件目录结构与 `agy plugin validate --strict` 可独立通过（完整工作流与约束在 Task 4 填充）。
- `scripts/validate-plugin.mjs`：实现严格检查（无 BOM、无本机路径、无 `${CLAUDE_PLUGIN_ROOT}`、bundle 文件非空、双产物存在性、semver 一致性）。

- [ ] **步骤 4：运行自研校验器、单元测试与官方 `agy plugin validate`**

运行：`npm test && npm run validate:plugin && agy plugin validate ./plugins/cursor-delegate --strict --json`
预期：`npm test` 全绿；`validate-plugin.mjs` 通过；`agy plugin validate` 返回 `mcpServers: 1`、`skills: 1` 且无 error/warning。

- [ ] **步骤 5：Commit**

```bash
git add plugins/cursor-delegate/plugin.json plugins/cursor-delegate/mcp_config.json plugins/cursor-delegate/assets scripts/validate-plugin.mjs test/antigravity-plugin.test.js
git commit -m "feat: add Antigravity plugin manifest, mcp_config, and validator"
```

---

### 任务 4：编写 Antigravity 适配版 Skill、Reference 与项目文档

**文件：**
- 创建：`plugins/cursor-delegate/skills/cursor-delegate/SKILL.md`
- 创建：`plugins/cursor-delegate/skills/cursor-delegate/reference.md`
- 创建：`README.md`、`README.zh-CN.md`、`AGENTS.md`
- 更新：`test/antigravity-plugin.test.js`（增加文档/Skill 契约断言）

- [ ] **步骤 1：在 `test/antigravity-plugin.test.js` 增加 Skill 与文档契约测试**

断言 `plugins/cursor-delegate/skills/cursor-delegate/SKILL.md` 必须包含：
- `name: cursor-delegate`
- 禁止用 `run_command` 直接调用 `cursor-agent`
- 禁止在用户要求委派 Cursor 时用原生 `invoke_subagent` / `swarm` 替代
- 说明 `jobs`/`archive`/`purge` 若非 `eager` 时需通过 `call_mcp_tool` 调用
- 说明同步 `delegate` 超时或长时间跨会话场景下使用 `start` -> `wait` -> `result`
- 明确由 Antigravity 独立执行 `git status` / `git diff` 与测试验收

- [ ] **步骤 2：运行测试验证新增断言失败**

运行：`node --test test/antigravity-plugin.test.js`
预期：FAIL，缺少 `SKILL.md`。

- [ ] **步骤 3：编写 `SKILL.md`、`reference.md` 与 `README.md` / `README.zh-CN.md` / `AGENTS.md`**

- 基于上游 `skills/delegate/SKILL.md` 与 `reference.md` 改写为 Antigravity 语境，去除 Claude/Codex 专属描述，保留所有协议字段、错误处理表、budget 规则与安全边界。
- `README.zh-CN.md` 与 `README.md` 包含 `agy plugin validate ./plugins/cursor-delegate --strict`、`agy plugin install ./plugins/cursor-delegate`、`agy plugin list --json` 及 Windows junction 回退说明。

- [ ] **步骤 4：运行全量校验与测试**

运行：`npm run typecheck && npm run build:plugin && npm test && npm run validate:plugin && agy plugin validate ./plugins/cursor-delegate --strict --json`
预期：全部通过，`agy plugin validate` 显示 `mcpServers: 1`, `skills: 1`, `findings: []`。

- [ ] **步骤 5：Commit**

```bash
git add plugins/cursor-delegate/skills README.md README.zh-CN.md AGENTS.md test/antigravity-plugin.test.js
git commit -m "docs: add Antigravity-adapted cursor-delegate skill and README"
```

---

### 任务 5：本机 Antigravity 安装与真实端到端联调验收

**文件：**
- 创建：`docs/verification-2026-11-16.md`（记录真实安装、Schema 加载、超时实测与端到端验收证据）
- 视实测结果微调：`plugins/cursor-delegate/mcp_config.json`（仅当 `timeoutSeconds: 21660` 或 `zod v4` 出现兼容问题时调整并重跑 Task 3/4 验证）

- [ ] **步骤 1：安装插件到本机 Antigravity**

运行：
```powershell
agy plugin validate ./plugins/cursor-delegate --strict
agy plugin install ./plugins/cursor-delegate
agy plugin list --json
```
（若 Windows 目录联接报错，则将 `plugins/cursor-delegate` 复制到 `C:\Users\liuxi\.gemini\config\plugins\cursor-delegate` 后再执行 `agy plugin list --json`。）
预期：`cursor-delegate` 状态为 `enabled: true`, `skills: ["cursor-delegate"]`, `mcpServers: ["cursor-delegate"]`。

- [ ] **步骤 2：在新建 Antigravity 对话中验证工具加载与 `doctor({ deep: true })`**

验证 `zod v4` Schema 正常注册，核心工具直接可用，懒加载工具可通过 `call_mcp_tool` 读取并调用；执行 `doctor({ deep: true })` 返回 `handshake.ok: true`。

- [ ] **步骤 3：验证同步 `delegate`（`ask` / `plan` / `agent`）与 `timeoutSeconds` 行为**

在测试目录触发一次小范围同步 `delegate`，核实返回的 `sessionId`、`result` 与真实 `git diff`；确认 `timeoutSeconds: 21660` 未被 Antigravity 拒绝或截断（如有上限限制则记录实测阈值并更新 `mcp_config.json` 与 `SKILL.md`）。

- [ ] **步骤 4：验证持久后台全链路（`start` -> `status` -> `wait` -> `result` -> `archive` -> `purge`）**

确认打包后的 `mcp/job-runner.mjs` 能被独立拉起并持久化运行、`wait` 正常推进 `revision`、`result` 返回完整结果、归档与清理工作正常。

- [ ] **步骤 5：记录验收报告并最终 Commit**

将以上实际观察到的命令输出与验证结论写入 `docs/verification-2026-11-16.md`，若有配置调整同步重新运行 `npm test && npm run validate:plugin && agy plugin validate ./plugins/cursor-delegate --strict`，然后提交。

```bash
git add docs/verification-2026-11-16.md plugins/cursor-delegate
git commit -m "chore: record Antigravity end-to-end verification results"
```
