import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolveRunnerPath } from "../src/job-tools.js";
import { readVersionFromModuleUrl } from "../src/version.js";
import { payload, waitForTerminal } from "./fixtures/async-lifecycle-client.mjs";

const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PKG = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
const ACP_FIXTURE = fileURLToPath(new URL("./fixtures/async-acp.js", import.meta.url));

test("resolveRunnerPath prefers job-runner.js and falls back to sibling job-runner.mjs", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cdm-runner-resolve-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const fakeMeta = pathToFileURL(path.join(dir, "server.mjs")).href;
  assert.throws(
    () => resolveRunnerPath(fakeMeta),
    (err) => err?.reason === "runner-not-found"
  );

  const mjsPath = path.join(dir, "job-runner.mjs");
  await writeFile(mjsPath, "// bundled runner\n", "utf8");
  assert.equal(resolveRunnerPath(fakeMeta), mjsPath);

  const jsPath = path.join(dir, "job-runner.js");
  await writeFile(jsPath, "// source runner\n", "utf8");
  assert.equal(resolveRunnerPath(fakeMeta), jsPath);
});

test("readVersionFromModuleUrl falls back to plugin.json when package.json is absent", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cdm-version-resolve-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const mcpDir = path.join(dir, "mcp");
  await mkdir(mcpDir, { recursive: true });
  await writeFile(path.join(dir, "plugin.json"), JSON.stringify({ name: "cursor-delegate", version: "9.8.7" }), "utf8");

  const fakeMeta = pathToFileURL(path.join(mcpDir, "server.mjs")).href;
  assert.equal(readVersionFromModuleUrl(fakeMeta), "9.8.7");

  await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "pkg", version: "1.2.3" }), "utf8");
  assert.equal(readVersionFromModuleUrl(fakeMeta), "1.2.3");
});

test("bundled mcp/server.mjs runs without node_modules or package.json and spawns mcp/job-runner.mjs", async (t) => {
  const bundleDir = path.join(ROOT, "plugins", "cursor-delegate", "mcp");
  const serverBundle = path.join(bundleDir, "server.mjs");
  const runnerBundle = path.join(bundleDir, "job-runner.mjs");
  assert.ok(existsSync(serverBundle), "plugins/cursor-delegate/mcp/server.mjs must exist");
  assert.ok(existsSync(runnerBundle), "plugins/cursor-delegate/mcp/job-runner.mjs must exist");

  const isolated = await mkdtemp(path.join(tmpdir(), "cdm-isolated-plugin-"));
  const stateDir = await mkdtemp(path.join(tmpdir(), "cdm-isolated-state-"));
  t.after(async () => {
    await rm(isolated, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
  });

  await mkdir(path.join(isolated, "mcp"), { recursive: true });
  await writeFile(path.join(isolated, "plugin.json"), JSON.stringify({ name: "cursor-delegate", version: PKG.version }), "utf8");
  await cp(serverBundle, path.join(isolated, "mcp", "server.mjs"));
  await cp(runnerBundle, path.join(isolated, "mcp", "job-runner.mjs"));

  const isolatedServer = path.join(isolated, "mcp", "server.mjs");
  const { stdout } = await execFileAsync(process.execPath, [isolatedServer, "--version"], { timeout: 10_000 });
  assert.equal(stdout.trim(), PKG.version);

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [isolatedServer],
    cwd: isolated,
    stderr: "pipe",
    env: {
      ...process.env,
      CURSOR_DELEGATE_STATE_DIR: stateDir,
      ACP_AGENT_COMMAND: process.execPath,
      ACP_AGENT_ARGS: `"${ACP_FIXTURE}"`,
      ASYNC_ACP_DURATION_MS: "150",
      ASYNC_ACP_SESSION_ID: "bundled-runner-session",
      ASYNC_ACP_LOG: path.join(stateDir, "events.ndjson"),
    },
  });
  const client = new Client({ name: "bundled-smoke-test", version: "1.0.0" });
  await client.connect(transport);
  try {
    const started = payload(await client.callTool({
      name: "start",
      arguments: {
        spec: "run bundled job runner smoke test",
        workspace: isolated,
        model: "composer-2.5",
        clientRequestId: "bundled-smoke-once",
      },
    }));
    const { job } = await waitForTerminal(client, started.jobId);
    assert.equal(job.status, "succeeded");
    const finalResult = payload(await client.callTool({
      name: "result",
      arguments: { jobId: started.jobId },
    }));
    assert.equal(finalResult.status, "succeeded");
    assert.equal(finalResult.sessionId, "bundled-runner-session");
  } finally {
    await client.close();
  }
});
