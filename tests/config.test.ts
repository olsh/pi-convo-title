import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { defaults, fileSettings } from "../src/config.ts";

test("personal settings round-trip, replace safely, and reject bad provider configuration", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pi-convo-title-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "pi-convo-title.json");
  const store = fileSettings(path);
  assert.deepEqual(await store.load(), defaults);
  await store.save({ ...defaults, provider: "custom", modelId: "model/subpath" });
  const selected = { provider: "custom", modelId: "model/subpath", autoAfterTurns: 0 };
  await store.save(selected);
  assert.deepEqual(await store.load(), selected);
  assert.deepEqual(await readdir(directory), ["pi-convo-title.json"]);
  await writeFile(path, '{"provider":""}');
  await assert.rejects(store.load(), /Invalid settings/);
  await writeFile(path, '{"autoAfterTurns":-1}');
  await assert.rejects(store.load(), /Invalid settings/);
});
