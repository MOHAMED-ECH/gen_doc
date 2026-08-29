import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore, seedDemoData } from "../store.js";
import { authenticateRequest, collectionIdsForPermission } from "../authorization.js";
import {
  createAuditPackage,
  revokeAuditPackage,
  verifyAuditPackage
} from "../workflows.js";
import { createDeterministicZip, readZipEntries } from "../zip.js";

test("deterministic ZIP writer preserves stable order and exact bytes", () => {
  const entries = [
    { path: "z-last.txt", data: Buffer.from("last") },
    { path: "a-first.json", data: Buffer.from("{\"ok\":true}\n") }
  ];
  const first = createDeterministicZip(entries, { timestamp: "2026-08-29T12:00:00.000Z" });
  const second = createDeterministicZip(entries.toReversed(), { timestamp: "2026-08-29T12:00:00.000Z" });

  assert.deepEqual(first, second);
  const unpacked = readZipEntries(first);
  assert.deepEqual(unpacked.map((entry) => entry.path), ["a-first.json", "z-last.txt"]);
  assert.equal(unpacked[0].data.toString("utf8"), "{\"ok\":true}\n");
});

test("audit package is downloadable only after complete hash and Ed25519 verification", async (t) => {
  const artifactDir = await temporaryDirectory(t);
  const store = createStore();
  seedDemoData(store);
  const auditPackage = await createAuditPackage(store, {
    scope: { type: "workspace", value: "current" },
    purpose: "Verification de conformite",
    include_content: false
  }, {
    artifactDir,
    generatedAt: "2026-08-29T12:00:00.000Z",
    packageId: "auditpkg_test-golden"
  });

  assert.equal(auditPackage.status, "available");
  assert.equal(auditPackage.signature.algorithm, "Ed25519");
  assert.equal(auditPackage.include_content, false);
  assert.match(auditPackage.artifact.sha256, /^sha256:[a-f0-9]{64}$/);
  const archive = await readFile(join(artifactDir, auditPackage.artifact.file_name));
  const entries = readZipEntries(archive);
  const paths = entries.map((entry) => entry.path);
  assert.deepEqual(paths, paths.toSorted((left, right) => left.localeCompare(right, "en")));
  assert.ok(paths.includes("manifest.json"));
  assert.ok(paths.includes("checksums.sha256"));
  assert.ok(paths.includes("signature.json"));
  assert.ok(paths.includes("governance/audit-events.jsonl"));

  const packageText = entries.map((entry) => entry.data.toString("utf8")).join("\n");
  assert.doesNotMatch(packageText, /text_content/);
  assert.doesNotMatch(packageText, /secret_ref|api_key|access_token|password/i);
  assert.doesNotMatch(packageText, /[A-Za-z]:[\\/]/);

  const verification = await verifyAuditPackage(store, auditPackage.id, { artifactDir });
  assert.equal(verification.status, "valid");
  assert.equal(verification.downloadable, true);
  assert.equal(verification.errors.length, 0);
  assert.ok(verification.files_verified >= 10);
});

test("verification detects a one-byte archive alteration", async (t) => {
  const artifactDir = await temporaryDirectory(t);
  const store = createStore();
  const auditPackage = await createAuditPackage(store, {
    scope: { type: "workspace", value: "current" }
  }, {
    artifactDir,
    generatedAt: "2026-08-29T12:00:00.000Z",
    packageId: "auditpkg_test-tamper"
  });
  const artifactPath = join(artifactDir, auditPackage.artifact.file_name);
  const archive = await readFile(artifactPath);
  archive[Math.floor(archive.length / 3)] ^= 0x01;
  await writeFile(artifactPath, archive);

  const verification = await verifyAuditPackage(store, auditPackage.id, { artifactDir });
  assert.equal(verification.status, "invalid");
  assert.equal(verification.downloadable, false);
  assert.ok(verification.errors.length > 0);
});

test("content inclusion fails closed until collection ACL enforcement exists", async (t) => {
  const artifactDir = await temporaryDirectory(t);
  const store = createStore();
  await assert.rejects(
    createAuditPackage(store, {
      scope: { type: "workspace", value: "current" },
      include_content: true,
      purpose: "Export complet"
    }, { artifactDir }),
    (error) => error.code === "content_export_not_authorized" && error.status === 403
  );
  assert.equal(store.auditPackages.size, 0);
});

test("authorized collection content is included with an ACL decision", async (t) => {
  const artifactDir = await temporaryDirectory(t);
  const store = createStore();
  seedDemoData(store);
  const actor = authenticateRequest(store, { "x-dossier-user": "user_demo" });
  const auditPackage = await createAuditPackage(store, {
    scope: { type: "collection", value: "col_policy" },
    include_content: true,
    purpose: "Controle approfondi du document",
    justification: "Revue de conformite explicitement autorisee"
  }, {
    artifactDir,
    actor,
    authorization: {
      metadata_collection_ids: collectionIdsForPermission(actor, "audit.metadata"),
      content_collection_ids: collectionIdsForPermission(actor, "audit.content_export")
    }
  });

  assert.equal(auditPackage.include_content, true);
  assert.deepEqual(auditPackage.collection_ids, ["col_policy"]);
  const archive = await readFile(join(artifactDir, auditPackage.artifact.file_name));
  const entries = readZipEntries(archive);
  assert.ok(entries.some((entry) => entry.path.startsWith("content/documents/")));
  const authorization = JSON.parse(entries.find((entry) => entry.path === "scope/authorization.json").data);
  assert.equal(authorization.content_export.decision, "allowed_by_collection_acl");
  const verification = await verifyAuditPackage(store, auditPackage.id, { artifactDir, actor });
  assert.equal(verification.status, "valid");
});

test("audit metadata export rejects any unauthorized collection in its scope", async (t) => {
  const artifactDir = await temporaryDirectory(t);
  const store = createStore();
  const actor = authenticateRequest(store, { "x-dossier-user": "user_auditor" });
  await assert.rejects(
    createAuditPackage(store, {
      scope: { type: "workspace", value: "current" },
      include_content: false
    }, {
      artifactDir,
      actor,
      authorization: {
        metadata_collection_ids: collectionIdsForPermission(actor, "audit.metadata"),
        content_collection_ids: []
      }
    }),
    (error) => error.code === "audit_scope_access_denied" && error.status === 403
  );
});

test("revoked packages remain verifiable but are not downloadable", async (t) => {
  const artifactDir = await temporaryDirectory(t);
  const store = createStore();
  const auditPackage = await createAuditPackage(store, {
    scope: { type: "workspace", value: "current" }
  }, { artifactDir });
  revokeAuditPackage(store, auditPackage.id, { justification: "Demande annulee par le responsable" });

  const verification = await verifyAuditPackage(store, auditPackage.id, { artifactDir });
  assert.equal(verification.status, "valid");
  assert.equal(verification.lifecycle_status, "revoked");
  assert.equal(verification.downloadable, false);
});

test("a sealed audit ZIP can never be overwritten", async (t) => {
  const artifactDir = await temporaryDirectory(t);
  const store = createStore();
  const options = {
    artifactDir,
    generatedAt: "2026-08-29T12:00:00.000Z",
    packageId: "auditpkg_test-immutable"
  };
  const first = await createAuditPackage(store, {
    scope: { type: "workspace", value: "current" }
  }, options);
  const artifactPath = join(artifactDir, first.artifact.file_name);
  const sealedBytes = await readFile(artifactPath);

  await assert.rejects(
    createAuditPackage(store, { scope: { type: "workspace", value: "current" } }, options),
    (error) => error.code === "EEXIST"
  );
  assert.deepEqual(await readFile(artifactPath), sealedBytes);
});

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), "dossier-audit-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
