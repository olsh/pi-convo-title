import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { log } from "node:console";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const destination = "artifacts";
mkdirSync(destination, { recursive: true });
const packArgs = ["pack", "--json", "--ignore-scripts", "--pack-destination", destination];
const result = process.env.npm_execpath
  ? execFileSync(process.execPath, [process.env.npm_execpath, ...packArgs], { encoding: "utf8" })
  : execFileSync("npm", packArgs, { encoding: "utf8", shell: process.platform === "win32" });

const [pack] = JSON.parse(result);
assert.equal(pack.name, "pi-convo-title");

const archive = join(destination, pack.filename);
const tar = (...args) => execFileSync("tar", args, { encoding: "utf8" });
const paths = tar("-tzf", archive).trim().split(/\r?\n/).sort();
assert.deepEqual(paths, [
  "package/LICENSE",
  "package/README.md",
  "package/package.json",
  "package/src/config.ts",
  "package/src/excerpt.ts",
  "package/src/generate.ts",
  "package/src/history.ts",
  "package/src/index.ts",
  "package/src/settings-ui.ts",
  "package/src/title-editor.ts",
  "package/src/title-footer.ts",
].sort(), "Unexpected npm tarball contents");
const manifest = JSON.parse(tar("-xOf", archive, "package/package.json"));
assert.deepEqual(manifest.pi?.extensions, ["./src/index.ts"]);
assert.ok(manifest.keywords.includes("pi-package"));
assert.deepEqual(manifest.dependencies ?? {}, {}, "Host Pi packages should not be runtime dependencies");
log("Verified " + archive + " (" + paths.length + " files)");
