import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Resolve the package or plugin version relative to the running module entrypoint.
 * Source checkouts read ../package.json; bundled Antigravity plugins read ../plugin.json.
 *
 * @param {string} [metaUrl]
 * @returns {string}
 */
export function readVersionFromModuleUrl(metaUrl = import.meta.url) {
  const parentDir = path.resolve(path.dirname(fileURLToPath(metaUrl)), "..");
  for (const filename of ["package.json", "plugin.json"]) {
    const candidate = path.join(parentDir, filename);
    if (!existsSync(candidate)) continue;
    const parsed = JSON.parse(readFileSync(candidate, "utf8"));
    if (typeof parsed?.version === "string" && parsed.version.length > 0) {
      return parsed.version;
    }
  }
  throw new Error(`No package.json or plugin.json with version found under ${parentDir}`);
}

function readVersionSafe() {
  try {
    return readVersionFromModuleUrl();
  } catch {
    return "0.0.0";
  }
}

// Captured once, for the ACP/MCP identity handshake that is sent at connect and never re-read.
export const VERSION = readVersionSafe();

// doctor reads fresh rather than using the constant: the MCP child is long-lived and
// /reload-plugins does not restart it, so a version captured at process start goes stale after
// an in-place upgrade — exactly when doctor is run to confirm the new version shipped. An
// un-restarted child running old code stays a gap, but no in-process value can close that.
export function readPackageVersion() {
  try {
    return readVersionFromModuleUrl();
  } catch {
    return VERSION;
  }
}
