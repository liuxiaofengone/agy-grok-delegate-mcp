import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const OUT_DIR = path.join(ROOT, "plugins", "cursor-delegate", "mcp");

mkdirSync(OUT_DIR, { recursive: true });

const shared = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  logLevel: "info",
  banner: {
    js: 'import { createRequire as __cdmCreateRequire } from "node:module"; const require = __cdmCreateRequire(import.meta.url);',
  },
};

await Promise.all([
  build({
    ...shared,
    entryPoints: [path.join(ROOT, "src", "server.js")],
    outfile: path.join(OUT_DIR, "server.mjs"),
  }),
  build({
    ...shared,
    entryPoints: [path.join(ROOT, "src", "job-runner.js")],
    outfile: path.join(OUT_DIR, "job-runner.mjs"),
  }),
]);
