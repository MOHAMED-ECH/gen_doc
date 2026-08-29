import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { configureAiProvider, updateAiRuntime } from "../ai-providers.js";
import { hydrateStore, persistStore, restoreStore, serializeStore } from "../persistence.js";
import { createStore } from "../store.js";
import { addBatchFiles, createBatch } from "../workflows.js";

test("persistent state round-trip restores maps and business settings", async () => {
  await withTemporaryState(async (stateFile) => {
    const source = createStore();
    updateAiRuntime(source, { mode: "local_preferred" });
    const batch = createBatch(source, { collection_id: "col_ops" }, idempotency("create-one"));
    addBatchFiles(source, batch.id, {
      files: [{ name: "preuve.txt", size: 42, source_hash: "sha256:proof" }]
    }, idempotency("files-one"));

    await persistStore(source, { stateFile });
    const restored = createStore();
    assert.equal(await restoreStore(restored, { stateFile }), true);

    assert.equal(restored.batches.size, 1);
    assert.equal(restored.batches.get(batch.id).files.length, 1);
    assert.equal(restored.aiRuntime.mode, "local_preferred");
    assert.equal(restored.persistence.restored, true);
  });
});

test("cloud secrets never enter the durable snapshot and providers fail closed", async () => {
  await withTemporaryState(async (stateFile) => {
    const secret = "sk-sensitive-persistence-test-value";
    const source = createStore();
    configureAiProvider(source, "openai", { api_key: secret, default_model: "approved-model" });
    await persistStore(source, { stateFile });

    const rawSnapshot = await readFile(stateFile, "utf8");
    assert.equal(rawSnapshot.includes(secret), false);
    assert.equal(rawSnapshot.includes("vault:ai-provider"), false);

    const restored = createStore();
    await restoreStore(restored, { stateFile });
    const provider = restored.aiProviders.get("openai");
    assert.equal(provider.configured, false);
    assert.equal(provider.enabled, false);
    assert.equal(restored.secretVault.size, 0);
  });
});

test("idempotency survives a snapshot restoration", async () => {
  await withTemporaryState(async (stateFile) => {
    const source = createStore();
    const createHeaders = idempotency("durable-create");
    const filesHeaders = idempotency("durable-files");
    const batch = createBatch(source, { collection_id: "col_policy" }, createHeaders);
    addBatchFiles(source, batch.id, { files: [{ name: "unique.txt", size: 8 }] }, filesHeaders);
    await persistStore(source, { stateFile });

    const restored = createStore();
    await restoreStore(restored, { stateFile });
    const replayed = createBatch(restored, { collection_id: "col_ops" }, createHeaders);
    addBatchFiles(restored, replayed.id, { files: [{ name: "second.txt", size: 9 }] }, filesHeaders);

    assert.equal(replayed.id, batch.id);
    assert.equal(restored.batches.size, 1);
    assert.equal(replayed.files.length, 1);
  });
});

test("snapshot validation rejects incompatible schema versions", () => {
  const snapshot = serializeStore(createStore());
  snapshot.schema_version = 999;
  assert.throws(
    () => hydrateStore(createStore(), snapshot),
    /Unsupported state schema version/
  );
});

function idempotency(value) {
  return { "idempotency-key": value };
}

async function withTemporaryState(run) {
  const root = await mkdtemp(join(tmpdir(), "dossier-state-"));
  const stateFile = join(root, "state.json");
  try {
    await run(stateFile);
  } finally {
    const resolvedRoot = resolve(root);
    const resolvedTemp = resolve(tmpdir());
    assert.ok(resolvedRoot.startsWith(`${resolvedTemp}\\`) || resolvedRoot.startsWith(`${resolvedTemp}/`));
    await rm(resolvedRoot, { recursive: true, force: true });
  }
}
