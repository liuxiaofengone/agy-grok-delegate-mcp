---
name: cursor-delegate
description: >
  Delegate implementation to Cursor via the cursor-delegate MCP server in Antigravity.
  Use when the user says delegate to Cursor, Composer, or cursor-agent; have Cursor
  handle or do this; offload this; send this to Composer; use Composer/Cursor for
  coding; hand off implementation; plan before building; ask Cursor a question
  about the codebase; resume a delegation session; or diagnose delegation that is failing
  or not set up. Never shell out to cursor-agent via run_command and never substitute
  Antigravity native subagents when Cursor execution is requested.
license: MIT
---

# Cursor Delegate (Antigravity)

Antigravity owns the spec, plan, review, independent verification, and final completion decision. Cursor (`cursor-agent` over ACP) owns implementation execution through the `cursor-delegate` MCP server.

## Rules

- **Never bypass the MCP server**: do not run `cursor-agent` or `agent` via `run_command`.
- **Never substitute Antigravity native subagents**: when the user asks to delegate to Cursor / Composer / `cursor-agent`, do not use `invoke_subagent` or `swarm` instead of the `cursor-delegate` MCP tools.
- **Tool loading in Antigravity**:
  - All 10 MCP tools (`status`, `result`, `doctor`, `delegate`, `start`, `wait`, `cancel`, `jobs`, `archive`, `purge`) are lazy-loaded via `call_mcp_tool` (`mcp_config.json` intentionally omits `"eager": true` so Antigravity does not drop `status`, `result`, or `doctor` from the enabled toolset).
  - Read a tool's schema first and invoke it through `call_mcp_tool`.
- **Scale effort to the task**:
  - Trivial (one-liner, rename, typo): handle directly when delegation overhead exceeds the task.
  - Medium (multi-file feature or refactor): one synchronous `delegate` call.
  - Large or risky (architecture, wide rewrites): `mode: "plan"` first, present the plan for approval, then resume the same session with `mode: "agent"`.
  - Advisory Q&A only: `mode: "ask"`.

## Synchronous vs Durable Execution

- **Default to synchronous `delegate`**: the plugin configures `timeoutSeconds: 21660` (matching the bridge's six-hour hard cap plus host overhead).
- **Use durable `start` -> `status` / `wait` -> `result` when**:
  - Work must survive host/chat exit, run detached in parallel, or return a `jobId` immediately; or
  - The current Antigravity host enforces a shorter per-call timeout and interrupts a long synchronous `delegate`.
- **On synchronous transport timeout**: outcome on disk is unknown. Do not blindly resend the brief or start a duplicate writer. If `resumeSessionId` was captured, check `git status` / `git diff` first and resume only if appropriate; otherwise use `start` for long-running turns.

## Delegation Workflow

1. **Build the brief inline** in `spec`:
   - **Goal** — exact outcome required.
   - **Scope** — allowed files/directories and explicit boundaries.
   - **Decisions already made** — constraints and verbatim user values (error codes, formats, limits).
   - **Done when** — verifiable end-state acceptance criteria and test commands for Cursor to run.
   - **Gaps to report back** — ask Cursor to report any unmet criterion and any assumption it had to make.
   - Point at file paths ("follow the pattern in `src/api/auth.js`") rather than pasting large code blocks. Use `contextFiles` for images or external references.
2. **Pass a tight `workspace`**: always pass the smallest existing directory containing the task's files (or the project root). Never pass `$HOME` or `/`, and never create a directory just for the call.
3. **Select and confirm `model` explicitly (no default)**:
   - Unless the user already specified an exact model id in this conversation, call `doctor({ deep: true })` first to list `agent.handshake.models` (and `currentModel`), present the available models to the user to choose and confirm, and wait for confirmation before calling `delegate` or `start`.
   - Pass the confirmed `model` explicitly on every `delegate` and `start` call (omitting `model` fails schema validation). Keep `fast: false` and `effort` unset unless the user explicitly asks otherwise.
4. **Independently review & verify**:
   - Inspect `filesReportedByEditTools` (may be empty if Cursor edited via shell), `todoProgress`, and `protocolWarnings`.
   - Always run `git status` and inspect the real `git diff` yourself—even for `mode: "plan"` or `mode: "ask"`, because every ACP permission is auto-approved and modes are instructions rather than sandboxes.
   - Run tests, typecheck, or build commands independently before declaring completion.
   - If acceptance criteria fail, resume the **same** `sessionId` via `resumeSessionId` with the specific failure (verify `resumed: true` in the response). After 2 failed resumes, start a fresh session with a sharper brief.

## Durable Jobs (`start` -> `wait` -> `result`)

1. Generate a stable `clientRequestId` for idempotent submission (`start`).
2. Poll `status({ jobId })` or `wait({ jobId, afterRevision, timeoutMs: 30000 })` (`wait` is capped at 30 seconds; `timedOut: true` is normal and does not mutate or retry the job).
3. Once terminal (`succeeded`, `failed`, `cancelled`, `interrupted`), call `result({ jobId })` and independently inspect `git diff` and tests.
4. Use `cancel({ jobId })` for advisory cancel (`force: true` only when forced local termination is requested). Never automatically retry `interrupted` or `budget-exceeded` jobs.
5. Use `jobs`, `archive`, and `purge` (`confirm: true` required) via `call_mcp_tool` only when inspecting or cleaning terminal records.

## Diagnostics & Clarifying Questions

- Run `doctor({ deep: true })` when setup fails or model/effort options are uncertain.
- When Cursor needs a clarification, it returns its question in `result` and ends the turn. Answer by calling `delegate` with `resumeSessionId` and your answer in `spec`.
- Full field tables, failure reason codes, and execution budget semantics are documented in [reference.md](reference.md).
