import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

export function splitArgs(raw) {
  const args = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const m of String(raw || "").matchAll(re)) {
    args.push(m[1] ?? m[2] ?? m[3]);
  }
  return args;
}

// The Grok Build TUI installer (irm https://x.ai/cli/install.ps1 | iex) puts a native binary in
// ~/.grok/bin and adds that to the user PATH. A host started before the install, or with a
// trimmed PATH, does not see it, so the install location is checked before falling back to PATH.
export function defaultAgentCommand(env = process.env, platform = process.platform) {
  const home = platform === "win32" ? env.USERPROFILE : env.HOME;
  if (home) {
    const join = platform === "win32" ? path.win32.join : path.posix.join;
    const installed = join(home, ".grok", "bin", platform === "win32" ? "grok.exe" : "grok");
    if (existsSync(installed)) return installed;
  }
  return "grok";
}

// `grok agent stdio` is the ACP endpoint. grok is a native executable, so no shell is involved
// on any platform and arguments reach it without a quoting round trip.
/** @param {string[] | undefined} [launcherArgs] */
export function resolveAcpSpawn(launcherArgs) {
  const command = process.env.ACP_AGENT_COMMAND || defaultAgentCommand();
  const args = launcherArgs || (
    process.env.ACP_AGENT_ARGS
      ? splitArgs(process.env.ACP_AGENT_ARGS)
      : ["agent", "stdio"]
  );
  return { command, args, options: { shell: false, windowsHide: true } };
}
