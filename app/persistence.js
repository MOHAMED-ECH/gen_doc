import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { nowIso } from "./domain.js";
import { ensureAuthorizationState } from "./authorization.js";

const appDir = fileURLToPath(new URL(".", import.meta.url));
const defaultStateFile = join(appDir, "data", "state.json");
const stateSchemaVersion = 1;
const writeQueues = new WeakMap();

const MAP_FIELDS = [
  "batches",
  "documents",
  "queryRuns",
  "generationProjects",
  "connectors",
  "aiProviders",
  "auditPackages",
  "idempotencyRecords"
];

const ARRAY_FIELDS = [
  "tenants",
  "users",
  "roles",
  "collectionGrants",
  "collections",
  "policyReleases",
  "auditEvents"
];

export function serializeStore(store) {
  const state = {};
  for (const field of ARRAY_FIELDS) state[field] = structuredClone(store[field] ?? []);
  for (const field of MAP_FIELDS) {
    const entries = field === "aiProviders"
      ? [...(store[field] ?? new Map()).entries()].map(([id, provider]) => [id, providerForDisk(provider)])
      : [...(store[field] ?? new Map()).entries()];
    state[field] = structuredClone(entries);
  }
  state.aiRuntime = structuredClone(store.aiRuntime);

  return {
    format: "dossier-local-state",
    schema_version: stateSchemaVersion,
    generated_at: nowIso(),
    state
  };
}

export function hydrateStore(targetStore, snapshot) {
  validateSnapshot(snapshot);
  const state = snapshot.state;

  for (const field of ARRAY_FIELDS) {
    targetStore[field] = structuredClone(state[field] ?? targetStore[field] ?? []);
  }
  for (const field of MAP_FIELDS) {
    targetStore[field] = new Map(structuredClone(state[field] ?? []));
  }
  targetStore.aiRuntime = structuredClone(state.aiRuntime ?? targetStore.aiRuntime);
  ensureAuthorizationState(targetStore);

  // Secrets require a dedicated vault. The local snapshot always fails closed.
  targetStore.secretVault = new Map();
  for (const provider of targetStore.aiProviders.values()) {
    if (provider.kind !== "cloud") continue;
    provider.enabled = false;
    provider.configured = false;
    provider.status = "not_configured";
    provider.secret_ref = null;
    delete provider.secret_fingerprint;
    delete provider.secret_updated_at;
  }
  targetStore.persistence = {
    backend: "local_json",
    schema_version: stateSchemaVersion,
    restored: true,
    restored_at: nowIso(),
    last_saved_at: snapshot.generated_at ?? null,
    last_error: null
  };
  return targetStore;
}

export async function restoreStore(targetStore, options = {}) {
  const stateFile = options.stateFile ?? defaultStateFile;
  try {
    const snapshot = JSON.parse(await readFile(stateFile, "utf8"));
    hydrateStore(targetStore, snapshot);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") {
      targetStore.persistence = persistenceMetadata(false);
      return false;
    }
    targetStore.persistence = {
      ...persistenceMetadata(false),
      last_error: error.message
    };
    throw persistenceError("state_restore_failed", `Persistent state could not be restored: ${error.message}`);
  }
}

export function persistStore(store, options = {}) {
  const stateFile = options.stateFile ?? defaultStateFile;
  const previous = writeQueues.get(store) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => writeSnapshot(store, stateFile));
  writeQueues.set(store, next);
  return next;
}

export function getPersistenceStatus(store) {
  return {
    ...store.persistence,
    state_file: relative(appDir, defaultStateFile).replaceAll("\\", "/"),
    secrets_persisted: false,
    durability: "atomic_snapshot"
  };
}

async function writeSnapshot(store, stateFile) {
  const temporaryFile = `${stateFile}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await mkdir(dirname(stateFile), { recursive: true });
    const snapshot = serializeStore(store);
    await writeFile(temporaryFile, `${JSON.stringify(snapshot, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600
    });
    await rename(temporaryFile, stateFile);
    store.persistence = {
      backend: "local_json",
      schema_version: stateSchemaVersion,
      restored: store.persistence?.restored ?? false,
      restored_at: store.persistence?.restored_at ?? null,
      last_saved_at: snapshot.generated_at,
      last_error: null
    };
    return getPersistenceStatus(store);
  } catch (error) {
    await rm(temporaryFile, { force: true }).catch(() => undefined);
    store.persistence = {
      ...persistenceMetadata(store.persistence?.restored ?? false),
      restored_at: store.persistence?.restored_at ?? null,
      last_saved_at: store.persistence?.last_saved_at ?? null,
      last_error: error.message
    };
    throw persistenceError("state_persist_failed", `Persistent state could not be saved: ${error.message}`);
  }
}

function providerForDisk(provider) {
  const persisted = structuredClone(provider);
  delete persisted.secret_ref;
  delete persisted.secret_fingerprint;
  delete persisted.secret_updated_at;
  if (persisted.kind === "cloud") {
    persisted.enabled = false;
    persisted.configured = false;
    persisted.status = "not_configured";
  }
  return persisted;
}

function validateSnapshot(snapshot) {
  if (!snapshot || snapshot.format !== "dossier-local-state" || typeof snapshot.state !== "object") {
    throw new Error("Unknown persistent state format.");
  }
  if (snapshot.schema_version !== stateSchemaVersion) {
    throw new Error(`Unsupported state schema version: ${snapshot.schema_version}.`);
  }
  for (const field of MAP_FIELDS) {
    if (snapshot.state[field] !== undefined && !Array.isArray(snapshot.state[field])) {
      throw new Error(`Persistent field ${field} must be an entry array.`);
    }
  }
}

function persistenceMetadata(restored) {
  return {
    backend: "local_json",
    schema_version: stateSchemaVersion,
    restored,
    restored_at: null,
    last_saved_at: null,
    last_error: null
  };
}

function persistenceError(code, message) {
  const error = new Error(message);
  error.status = 503;
  error.code = code;
  return error;
}
