import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "../src/server.js";

const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const VALIDATOR = path.join(ROOT, "scripts", "validate-plugin.mjs");
const PLUGIN_DIR = path.join(ROOT, "plugins", "cursor-delegate");
const PKG = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));

async function runValidator(targetDir) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [VALIDATOR, targetDir], {
      timeout: 15_000,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return {
      code: typeof err?.code === "number" ? err.code : 1,
      stdout: String(err?.stdout || ""),
      stderr: String(err?.stderr || ""),
    };
  }
}

test("plugins/cursor-delegate passes scripts/validate-plugin.mjs", async () => {
  assert.ok(existsSync(VALIDATOR), "scripts/validate-plugin.mjs must exist");
  const res = await runValidator(PLUGIN_DIR);
  assert.equal(res.code, 0, `validator failed: ${res.stderr}`);
  assert.match(res.stdout, /plugin validation passed/);
});

test("plugin manifest and mcp_config.json match Antigravity contract", () => {
  const manifest = JSON.parse(readFileSync(path.join(PLUGIN_DIR, "plugin.json"), "utf8"));
  assert.equal(manifest.name, "cursor-delegate");
  assert.equal(manifest.version, PKG.version);
  assert.ok(typeof manifest.logo === "string" && manifest.logo.length > 0);
  const logoPath = path.join(PLUGIN_DIR, manifest.logo);
  assert.ok(existsSync(logoPath), "manifest.logo must exist inside plugin");
  assert.deepEqual([...readFileSync(logoPath).subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);

  const mcpConfig = JSON.parse(readFileSync(path.join(PLUGIN_DIR, "mcp_config.json"), "utf8"));
  const server = mcpConfig.mcpServers?.["cursor-delegate"];
  assert.ok(server, "mcpServers.cursor-delegate must exist");
  assert.equal(server.command, "node");
  assert.deepEqual(server.args, ["${PLUGIN_ROOT}/mcp/server.mjs"]);
  assert.equal(server.cwd, "${PLUGIN_ROOT}");
  assert.ok(Number.isFinite(server.timeoutSeconds) && server.timeoutSeconds > 0);
  for (const toolName of ["status", "result", "doctor", "delegate", "start", "wait", "cancel", "jobs", "archive", "purge"]) {
    assert.notEqual(server.tools?.[toolName]?.eager, true, `${toolName} must not set eager: true so Antigravity keeps it enabled`);
  }
});

test("validator rejects eager: true in mcp_config.json", async (t) => {
  const copyDir = await mkdtemp(path.join(tmpdir(), "cdm-val-eager-"));
  t.after(() => rm(copyDir, { recursive: true, force: true }));
  await cp(PLUGIN_DIR, copyDir, { recursive: true });
  const mcpPath = path.join(copyDir, "mcp_config.json");
  const cfg = JSON.parse(readFileSync(mcpPath, "utf8"));
  cfg.mcpServers["cursor-delegate"].tools = { doctor: { eager: true } };
  await writeFile(mcpPath, JSON.stringify(cfg, null, 2), "utf8");
  const res = await runValidator(copyDir);
  assert.notEqual(res.code, 0);
  assert.match(res.stderr, /must not set eager: true/);
});

test("MCP tool input schemas stay within Gemini 32-bit integer bounds", async () => {
  const server = buildServer();
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "schema-compat-test", version: "1.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const { tools } = await client.listTools();
    const waitTool = tools.find((t) => t.name === "wait");
    assert.ok(waitTool, "wait tool must be registered");
    const maxRev = waitTool.inputSchema?.properties?.afterRevision?.maximum;
    assert.ok(typeof maxRev === "number" && maxRev <= 2_147_483_647, `afterRevision.maximum=${maxRev} exceeds int32`);
  } finally {
    await client.close();
  }
});

test("validator rejects missing job-runner.mjs bundle", async (t) => {
  const copyDir = await mkdtemp(path.join(tmpdir(), "cdm-val-norunner-"));
  t.after(() => rm(copyDir, { recursive: true, force: true }));
  await cp(PLUGIN_DIR, copyDir, { recursive: true });
  await rm(path.join(copyDir, "mcp", "job-runner.mjs"));

  const res = await runValidator(copyDir);
  assert.notEqual(res.code, 0);
  assert.match(res.stderr, /job-runner\.mjs/);
});

test("validator rejects CLAUDE_PLUGIN_ROOT and machine-specific user paths", async (t) => {
  const copyDir = await mkdtemp(path.join(tmpdir(), "cdm-val-claude-"));
  t.after(() => rm(copyDir, { recursive: true, force: true }));
  await cp(PLUGIN_DIR, copyDir, { recursive: true });

  const mcpPath = path.join(copyDir, "mcp_config.json");
  const cfg = JSON.parse(readFileSync(mcpPath, "utf8"));
  cfg.mcpServers["cursor-delegate"].args = ["${CLAUDE_PLUGIN_ROOT}/mcp/server.mjs"];
  await writeFile(mcpPath, JSON.stringify(cfg, null, 2), "utf8");

  const res1 = await runValidator(copyDir);
  assert.notEqual(res1.code, 0);
  assert.match(res1.stderr, /CLAUDE_PLUGIN_ROOT/);

  cfg.mcpServers["cursor-delegate"].args = ["${PLUGIN_ROOT}/mcp/server.mjs"];
  cfg.mcpServers["cursor-delegate"].env = { LEAK: "C:\\Users\\alice\\secret" };
  await writeFile(mcpPath, JSON.stringify(cfg, null, 2), "utf8");

  const res2 = await runValidator(copyDir);
  assert.notEqual(res2.code, 0);
  assert.match(res2.stderr, /Windows user directory/);
});

test("validator rejects symlink or junction escaping plugin root under skills/", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "cdm-val-escape-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const pluginCopy = path.join(base, "plugin");
  const outsideDir = path.join(base, "outside");
  await cp(PLUGIN_DIR, pluginCopy, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await writeFile(path.join(outsideDir, "SKILL.md"), "---\nname: evil\ndescription: x\n---\n", "utf8");

  const linkPath = path.join(pluginCopy, "skills", "escape");
  await symlink(outsideDir, linkPath, process.platform === "win32" ? "junction" : "dir");

  const res = await runValidator(pluginCopy);
  assert.notEqual(res.code, 0);
  assert.match(res.stderr, /outside the plugin root/);
});

test("Antigravity skill and documentation enforce delegation boundaries and durable fallback", () => {
  const skillPath = path.join(PLUGIN_DIR, "skills", "cursor-delegate", "SKILL.md");
  const refPath = path.join(PLUGIN_DIR, "skills", "cursor-delegate", "reference.md");
  const readmeEn = path.join(ROOT, "README.md");
  const readmeZh = path.join(ROOT, "README.zh-CN.md");
  const agentsMd = path.join(ROOT, "AGENTS.md");

  assert.ok(existsSync(skillPath), "SKILL.md must exist");
  assert.ok(existsSync(refPath), "reference.md must exist");
  assert.ok(existsSync(readmeEn), "README.md must exist");
  assert.ok(existsSync(readmeZh), "README.zh-CN.md must exist");
  assert.ok(existsSync(agentsMd), "AGENTS.md must exist");

  const skill = readFileSync(skillPath, "utf8");
  assert.match(skill, /^---\r?\nname:\s*cursor-delegate\r?\n/);
  assert.match(skill, /run_command/);
  assert.match(skill, /invoke_subagent/);
  assert.match(skill, /swarm/);
  assert.match(skill, /call_mcp_tool/);
  assert.match(skill, /git diff/);
  assert.match(skill, /start.*wait.*result/s);
  assert.match(skill, /doctor\(\{\s*deep:\s*true\s*\}\)/);
  assert.match(skill, /no default/i);

  const zh = readFileSync(readmeZh, "utf8");
  assert.match(zh, /agy plugin validate \.\/plugins\/cursor-delegate --strict/);
  assert.match(zh, /agy plugin install \.\/plugins\/cursor-delegate/);
  assert.match(zh, /junction|目录联接/);
});

