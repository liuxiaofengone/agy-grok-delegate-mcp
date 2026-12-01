import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { splitArgs, resolveAcpSpawn, defaultAgentCommand } from "../src/spawn.js";

test("splitArgs splits plain whitespace-separated tokens", () => {
  assert.deepEqual(splitArgs("acp --verbose"), ["acp", "--verbose"]);
  assert.deepEqual(splitArgs("  acp   --verbose  "), ["acp", "--verbose"]);
});

test("splitArgs keeps double-quoted arguments with spaces intact", () => {
  assert.deepEqual(splitArgs('acp --config "C:\\Program Files\\agent\\acp.json"'), [
    "acp",
    "--config",
    "C:\\Program Files\\agent\\acp.json",
  ]);
});

test("splitArgs keeps single-quoted arguments intact", () => {
  assert.deepEqual(splitArgs("run 'a b c' end"), ["run", "a b c", "end"]);
});

test("splitArgs handles empty and undefined input", () => {
  assert.deepEqual(splitArgs(""), []);
  assert.deepEqual(splitArgs(undefined), []);
});


function withEnv(vars, fn) {
  const prev = {};
  for (const k of Object.keys(vars)) { prev[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

test("resolveAcpSpawn defaults to grok agent stdio spawned directly", () => {
  withEnv({ ACP_AGENT_COMMAND: undefined, ACP_AGENT_ARGS: undefined }, () => {
    const spec = resolveAcpSpawn();
    assert.equal(spec.command, defaultAgentCommand());
    assert.match(path.basename(spec.command), /^grok(\.exe)?$/);
    assert.deepEqual(spec.args, ["agent", "stdio"]);
    assert.deepEqual(spec.options, { shell: false, windowsHide: true });
  });
});

test("an explicit ACP_AGENT_COMMAND is spawned directly without a shell", () => {
  withEnv({ ACP_AGENT_COMMAND: process.execPath, ACP_AGENT_ARGS: undefined }, () => {
    const spec = resolveAcpSpawn();
    assert.equal(spec.command, process.execPath);
    assert.deepEqual(spec.args, ["agent", "stdio"]);
    assert.equal(spec.options.shell, false);
  });
});

test("launcher args replace the default agent stdio args", () => {
  withEnv({ ACP_AGENT_COMMAND: process.execPath }, () => {
    assert.deepEqual(resolveAcpSpawn(["--version"]).args, ["--version"]);
  });
});

test("resolveAcpSpawn honors ACP_AGENT_ARGS with quoted segments", () => {
  withEnv({ ACP_AGENT_COMMAND: process.execPath, ACP_AGENT_ARGS: 'agent stdio --workdir "dir with spaces"' }, () => {
    assert.deepEqual(resolveAcpSpawn().args, ["agent", "stdio", "--workdir", "dir with spaces"]);
  });
});

test("defaultAgentCommand prefers ~/.grok/bin when the binary exists", () => {
  const home = mkdtempSync(path.join(tmpdir(), "grok-home-"));
  try {
    assert.equal(defaultAgentCommand({ USERPROFILE: home }, "win32"), "grok");
    assert.equal(defaultAgentCommand({ HOME: home }, "linux"), "grok");
    mkdirSync(path.join(home, ".grok", "bin"), { recursive: true });
    writeFileSync(path.join(home, ".grok", "bin", "grok.exe"), "");
    writeFileSync(path.join(home, ".grok", "bin", "grok"), "");
    assert.equal(defaultAgentCommand({ USERPROFILE: home }, "win32"), path.win32.join(home, ".grok", "bin", "grok.exe"));
    if (process.platform !== "win32") {
      assert.equal(defaultAgentCommand({ HOME: home }, "linux"), path.posix.join(home, ".grok", "bin", "grok"));
    }
    assert.equal(defaultAgentCommand({}, "win32"), "grok");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
