import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  sign as signBytes,
  verify as verifySignature
} from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeId, nowIso, normalizeText } from "./domain.js";
import { createDeterministicZip, readZipEntries } from "./zip.js";

const appDir = fileURLToPath(new URL(".", import.meta.url));
const defaultArtifactDir = join(appDir, "data", "audit-packages");
const PACKAGE_SCHEMA_VERSION = "1.0.0";
const GENERATOR_VERSION = "0.7.0";
const MAX_EXPIRATION_DAYS = 30;

export async function buildAuditPackage(store, payload = {}, options = {}) {
  const generatedAt = options.generatedAt ?? nowIso();
  const packageId = options.packageId ?? makeId("auditpkg");
  const requestedBy = options.actor?.id ?? (normalizeText(payload.requested_by) || "demo.user");
  const purpose = normalizeText(payload.purpose) || "Controle et tracabilite";
  const scope = resolveScope(store, payload.scope);
  const includeContent = Boolean(payload.include_content);
  const justification = normalizeText(payload.justification);
  authorizeScope(scope, includeContent, justification, options.authorization);
  const expiresAt = expirationDate(generatedAt, payload.expires_in_days);
  const payloadFiles = collectPackageFiles(store, {
    packageId,
    generatedAt,
    requestedBy,
    purpose,
    scope,
    includeContent,
    justification
  });
  const payloadEntries = [...payloadFiles.entries()]
    .map(([path, data]) => ({ path, data, ...fileMetadata(path, data) }))
    .sort((left, right) => left.path.localeCompare(right.path, "en"));

  const manifest = {
    schema_version: PACKAGE_SCHEMA_VERSION,
    package_id: packageId,
    generated_at: generatedAt,
    expires_at: expiresAt,
    generator: { name: "dossier-audit-builder", version: GENERATOR_VERSION, offline: true },
    scope: scope.public,
    requested_by: requestedBy,
    purpose,
    content_included: includeContent,
    files: payloadEntries.map(({ path, size, sha256, media_type, sensitivity }) => ({
      path,
      size,
      sha256,
      media_type,
      sensitivity,
      integrity: "checksums.sha256"
    })),
    seal_files: [
      { path: "manifest.json", integrity: "self-hash-in-checksums" },
      { path: "checksums.sha256", integrity: "ed25519-signature" },
      { path: "signature.json", integrity: "trusted-public-key-fingerprint" }
    ]
  };
  const manifestBytes = canonicalBuffer(manifest);
  const checksumTargets = [...payloadEntries.map(({ path, data }) => ({ path, data })), { path: "manifest.json", data: manifestBytes }]
    .sort((left, right) => left.path.localeCompare(right.path, "en"));
  const checksumsBytes = Buffer.from(checksumTargets
    .map(({ path, data }) => `${digestHex(data)}  ${path}`)
    .join("\n") + "\n", "utf8");

  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyDer = publicKey.export({ type: "spki", format: "der" });
  const signaturePayload = {
    package_id: packageId,
    manifest_sha256: digest(manifestBytes),
    checksums_sha256: digest(checksumsBytes)
  };
  const signatureInput = Buffer.from(canonicalJson(signaturePayload), "utf8");
  const signatureDocument = {
    schema_version: "1.0.0",
    package_id: packageId,
    algorithm: "Ed25519",
    signed_at: generatedAt,
    payload: signaturePayload,
    payload_sha256: digest(signatureInput),
    public_key_fingerprint: digest(publicKeyDer),
    public_key_spki_pem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    signature_base64: signBytes(null, signatureInput, privateKey).toString("base64")
  };
  const signatureBytes = canonicalBuffer(signatureDocument);
  const archiveEntries = [
    ...payloadEntries.map(({ path, data }) => ({ path, data })),
    { path: "manifest.json", data: manifestBytes },
    { path: "checksums.sha256", data: checksumsBytes },
    { path: "signature.json", data: signatureBytes }
  ];
  const archive = createDeterministicZip(archiveEntries, { timestamp: generatedAt });
  const artifactDir = options.artifactDir ?? defaultArtifactDir;
  const fileName = `audit-package-${packageId}.zip`;
  await writeArtifactAtomically(artifactDir, fileName, archive);

  return {
    id: packageId,
    status: "available",
    scope: scope.public,
    collection_ids: scope.collectionIds,
    requested_by: requestedBy,
    purpose,
    include_content: includeContent,
    generated_at: generatedAt,
    expires_at: expiresAt,
    manifest,
    signature: {
      algorithm: signatureDocument.algorithm,
      public_key_fingerprint: signatureDocument.public_key_fingerprint,
      payload_sha256: signatureDocument.payload_sha256
    },
    artifact: {
      file_name: fileName,
      media_type: "application/zip",
      size: archive.length,
      sha256: digest(archive)
    },
    verification: {
      status: "valid",
      verified_at: generatedAt,
      files_verified: checksumTargets.length,
      errors: []
    }
  };
}

export async function verifyAuditPackageArtifact(auditPackage, options = {}) {
  const verifiedAt = nowIso();
  const errors = [];
  let filesVerified = 0;
  try {
    const archive = await readAuditPackageArtifact(auditPackage, options);
    if (digest(archive) !== auditPackage.artifact?.sha256) errors.push("Archive SHA-256 does not match the sealed record.");
    if (archive.length !== auditPackage.artifact?.size) errors.push("Archive size does not match the sealed record.");
    const entries = readZipEntries(archive);
    const byPath = new Map(entries.map((entry) => [entry.path, entry.data]));
    const manifest = parseJsonEntry(byPath, "manifest.json");
    const signature = parseJsonEntry(byPath, "signature.json");
    const checksums = parseChecksums(byPath.get("checksums.sha256"));
    const expectedPaths = [
      ...(manifest.files ?? []).map((entry) => entry.path),
      ...(manifest.seal_files ?? []).map((entry) => entry.path)
    ].sort((left, right) => left.localeCompare(right, "en"));
    const actualPaths = [...byPath.keys()].sort((left, right) => left.localeCompare(right, "en"));
    if (canonicalJson(expectedPaths) !== canonicalJson(actualPaths)) errors.push("Archive entries do not match the manifest.");
    if (manifest.package_id !== auditPackage.id || signature.package_id !== auditPackage.id || signature.payload?.package_id !== auditPackage.id) {
      errors.push("Package identity mismatch.");
    }
    if (canonicalJson(manifest.scope) !== canonicalJson(auditPackage.scope)) errors.push("Package scope mismatch.");
    if (manifest.expires_at !== auditPackage.expires_at) errors.push("Package expiration mismatch.");
    if (manifest.content_included !== auditPackage.include_content) errors.push("Content inclusion policy mismatch.");

    for (const file of manifest.files ?? []) {
      const data = byPath.get(file.path);
      if (!data) continue;
      if (data.length !== file.size) errors.push(`Size mismatch: ${file.path}`);
      if (digest(data) !== file.sha256) errors.push(`Manifest hash mismatch: ${file.path}`);
    }
    for (const [path, expectedHash] of checksums) {
      const data = byPath.get(path);
      if (!data) {
        errors.push(`Checksum target missing: ${path}`);
        continue;
      }
      if (digestHex(data) !== expectedHash) errors.push(`Checksum mismatch: ${path}`);
      filesVerified += 1;
    }
    const expectedChecksumPaths = [...(manifest.files ?? []).map((entry) => entry.path), "manifest.json"]
      .sort((left, right) => left.localeCompare(right, "en"));
    const actualChecksumPaths = [...checksums.keys()].sort((left, right) => left.localeCompare(right, "en"));
    if (canonicalJson(expectedChecksumPaths) !== canonicalJson(actualChecksumPaths)) errors.push("Checksum coverage is incomplete.");

    const manifestBytes = byPath.get("manifest.json");
    const checksumsBytes = byPath.get("checksums.sha256");
    if (digest(manifestBytes) !== signature.payload?.manifest_sha256) errors.push("Signed manifest hash mismatch.");
    if (digest(checksumsBytes) !== signature.payload?.checksums_sha256) errors.push("Signed checksum hash mismatch.");
    const publicKey = createPublicKey(signature.public_key_spki_pem);
    const publicKeyDer = publicKey.export({ type: "spki", format: "der" });
    const fingerprint = digest(publicKeyDer);
    if (fingerprint !== signature.public_key_fingerprint) errors.push("Embedded public key fingerprint mismatch.");
    if (fingerprint !== auditPackage.signature?.public_key_fingerprint) errors.push("Public key is not trusted by the sealed record.");
    const signatureInput = Buffer.from(canonicalJson(signature.payload), "utf8");
    if (digest(signatureInput) !== signature.payload_sha256) errors.push("Signature payload hash mismatch.");
    if (!verifySignature(null, signatureInput, publicKey, Buffer.from(signature.signature_base64, "base64"))) {
      errors.push("Ed25519 signature verification failed.");
    }
    if (containsProhibitedMaterial(entries)) errors.push("Package contains a secret marker or an absolute local path.");
  } catch (error) {
    errors.push(error.message);
  }

  const expired = Date.parse(auditPackage.expires_at) <= Date.now();
  return {
    package_id: auditPackage.id,
    status: errors.length ? "invalid" : "valid",
    lifecycle_status: expired && auditPackage.status === "available" ? "expired" : auditPackage.status,
    downloadable: !errors.length && !expired && auditPackage.status === "available",
    verified_at: verifiedAt,
    files_verified: filesVerified,
    archive_sha256: auditPackage.artifact?.sha256 ?? null,
    signature_algorithm: auditPackage.signature?.algorithm ?? null,
    errors
  };
}

export async function readAuditPackageArtifact(auditPackage, options = {}) {
  const fileName = auditPackage.artifact?.file_name;
  const expected = `audit-package-${auditPackage.id}.zip`;
  if (!fileName || basename(fileName) !== fileName || fileName !== expected) {
    throw auditError(500, "invalid_audit_artifact", "Audit artifact reference is invalid.");
  }
  const artifactDir = options.artifactDir ?? defaultArtifactDir;
  try {
    return await readFile(join(artifactDir, fileName));
  } catch (error) {
    if (error.code === "ENOENT") throw auditError(410, "audit_artifact_missing", "Audit artifact is no longer available.");
    throw error;
  }
}

export function canonicalJson(value) {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort((left, right) => left.localeCompare(right, "en"));
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

function collectPackageFiles(store, context) {
  const { scope, generatedAt, requestedBy, purpose, packageId, includeContent, justification } = context;
  const documents = scope.documentIds.map((id) => store.documents.get(id)).filter(Boolean);
  const queryRuns = scope.queryIds.map((id) => store.queryRuns.get(id)).filter(Boolean);
  const generationProjects = scope.generationProjectIds.map((id) => store.generationProjects.get(id)).filter(Boolean);
  const batches = scope.batchIds.map((id) => store.batches.get(id)).filter(Boolean);
  const subjectIds = new Set([
    ...scope.documentIds,
    ...scope.queryIds,
    ...scope.generationProjectIds,
    ...scope.batchIds
  ]);
  const events = store.auditEvents
    .filter((event) => scope.public.type === "workspace" || subjectIds.has(event.subject?.id))
    .map((event) => sanitizeForAudit(event))
    .sort(compareTimestampAndId);
  const citations = queryRuns.flatMap((run) => (run.citations ?? []).map((citation) => ({
    id: citation.id,
    query_run_id: run.id,
    document_id: citation.document_id,
    document_version_id: citation.document_version_id,
    page: citation.page,
    bbox: citation.bbox,
    locator: citation.locator,
    segment_id: citation.segment_id,
    extraction_method: citation.extraction_method,
    confidence: citation.confidence,
    timecode: citation.timecode,
    quote_sha256: citation.quote ? digest(Buffer.from(citation.quote, "utf8")) : null
  })));
  const warnings = documents.flatMap((document) => (document.warnings ?? []).map((warning) => ({
    document_id: document.id,
    warning_sha256: digest(Buffer.from(String(warning), "utf8"))
  })));
  const files = new Map();
  files.set("README.txt", Buffer.from([
    "Dossier audit package",
    `Package: ${packageId}`,
    `Generated: ${generatedAt}`,
    "Document content is excluded. Verify checksums and signature before use.",
    ""
  ].join("\n"), "utf8"));
  files.set("scope/subjects.json", jsonBytes({
    scope: scope.public,
    batches: batches.map((batch) => ({ id: batch.id, status: batch.status, updated_at: batch.updated_at })),
    documents: documents.map((document) => ({ id: document.id, version_id: document.version_id })),
    query_runs: queryRuns.map((run) => ({ id: run.id, status: run.status })),
    generation_projects: generationProjects.map((project) => ({ id: project.id, status: project.status }))
  }));
  files.set("scope/authorization.json", jsonBytes({
    decision: "allowed",
    permission: "audit.export",
    requested_by: requestedBy,
    purpose,
    evaluated_at: generatedAt,
    authorized_collections: scope.collectionIds,
    content_export: {
      requested: includeContent,
      decision: includeContent ? "allowed_by_collection_acl" : "excluded_by_default",
      justification: includeContent ? justification : null
    }
  }));
  files.set("provenance/source-objects.json", jsonBytes(documents.map((document) => ({
    document_id: document.id,
    source_hash: document.source_hash,
    storage_reference: safeStorageReference(document.source_object_key)
  }))));
  files.set("provenance/document-versions.json", jsonBytes(documents.map((document) => ({
    document_id: document.id,
    version_id: document.version_id,
    source_hash: document.source_hash,
    classification: document.classification,
    language: document.language,
    pages: document.pages,
    imported_at: document.imported_at
  }))));
  files.set("provenance/extraction-runs.json", jsonBytes(documents.map((document) => ({
    document_id: document.id,
    version_id: document.version_id,
    extraction: sanitizeForAudit(document.extraction),
    segment_count: document.segments?.length ?? 0,
    figure_count: document.figures?.length ?? 0,
    stamp_count: document.stamps?.length ?? 0
  }))));
  files.set("provenance/classifications.json", jsonBytes(documents.map((document) => ({
    document_id: document.id,
    type: document.type,
    classification: document.classification,
    status: document.status
  }))));
  files.set("provenance/naming-decisions.json", jsonBytes(documents.map((document) => ({
    document_id: document.id,
    version_id: document.version_id,
    normalized_name: document.display_name
  }))));
  files.set("ai/model-releases.json", jsonBytes([...store.aiProviders.values()].map((provider) => ({
    id: provider.id,
    name: provider.name,
    kind: provider.kind,
    enabled: provider.enabled,
    default_model: provider.default_model,
    capabilities: provider.capabilities
  }))));
  files.set("ai/prompt-releases.json", jsonBytes([]));
  files.set("ai/retrieval-runs.json", jsonBytes(queryRuns.map((run) => ({
    id: run.id,
    status: run.status,
    mode: run.mode,
    question_sha256: digest(Buffer.from(run.question ?? "", "utf8")),
    execution: sanitizeForAudit(run.execution),
    created_at: run.created_at
  }))));
  const claims = queryRuns.flatMap((run) => (run.claims ?? []).map((claim) => ({
    query_run_id: run.id,
    id: claim.id,
    status: claim.status,
    citation_ids: claim.citation_ids ?? []
  })));
  files.set("ai/claims.json", jsonBytes(claims));
  files.set("ai/citations.json", jsonBytes(citations));
  files.set("governance/approvals.json", jsonBytes([]));
  files.set("governance/effective-policies.json", jsonBytes(sanitizeForAudit(store.policyReleases)));
  files.set("governance/audit-events.jsonl", Buffer.from(events.map((event) => canonicalJson(event)).join("\n") + (events.length ? "\n" : ""), "utf8"));
  files.set("quality/metrics.json", jsonBytes({
    documents: documents.length,
    ready: documents.filter((document) => document.status === "ready").length,
    needs_review: documents.filter((document) => document.status === "needs_review").length,
    average_quality: documents.length
      ? Number((documents.reduce((sum, document) => sum + Number(document.quality ?? 0), 0) / documents.length).toFixed(4))
      : null,
    citations: citations.length,
    audit_events: events.length
  }));
  files.set("quality/warnings.json", jsonBytes(warnings));
  if (includeContent) {
    for (const document of documents) {
      files.set(`content/documents/${document.id}.json`, jsonBytes({
        document_id: document.id,
        version_id: document.version_id,
        display_name: document.display_name,
        language: document.language,
        text_content: document.text_content,
        segments: document.segments ?? [],
        figures: document.figures ?? [],
        transcript: document.transcript ?? []
      }));
    }
  }
  return files;
}

function resolveScope(store, requestedScope) {
  const type = normalizeText(requestedScope?.type) || "workspace";
  const value = normalizeText(requestedScope?.value) || "current";
  const allDocumentIds = [...store.documents.keys()];
  const allBatchIds = [...store.batches.keys()];
  const allQueryIds = [...store.queryRuns.keys()];
  const allGenerationProjectIds = [...store.generationProjects.keys()];
  if (type === "workspace" && value === "current") {
    return {
      public: { type, value },
      collectionIds: store.collections.map((collection) => collection.id),
      documentIds: allDocumentIds,
      batchIds: allBatchIds,
      queryIds: allQueryIds,
      generationProjectIds: allGenerationProjectIds
    };
  }
  if (type === "document") {
    const document = requireSubject(store.documents, value, "document");
    return { public: { type, value }, collectionIds: [document.collection_id], documentIds: [value], batchIds: [], queryIds: [], generationProjectIds: [] };
  }
  if (type === "batch") {
    const batch = requireSubject(store.batches, value, "batch");
    return {
      public: { type, value },
      collectionIds: [batch.collection_id],
      documentIds: batch.files.map((file) => file.document_id).filter(Boolean),
      batchIds: [value],
      queryIds: [],
      generationProjectIds: []
    };
  }
  if (type === "question") {
    const query = requireSubject(store.queryRuns, value, "question");
    const documentIds = [...new Set((query.citations ?? []).map((citation) => citation.document_id).filter(Boolean))];
    return {
      public: { type, value },
      collectionIds: [...new Set(documentIds.map((id) => store.documents.get(id)?.collection_id).filter(Boolean))],
      documentIds,
      batchIds: [],
      queryIds: [value],
      generationProjectIds: []
    };
  }
  if (type === "generation_project") {
    const project = requireSubject(store.generationProjects, value, "generation project");
    return { public: { type, value }, collectionIds: project.corpus ?? [], documentIds: [], batchIds: [], queryIds: [], generationProjectIds: [value] };
  }
  if (type === "collection") {
    const collection = store.collections.find((item) => item.id === value);
    if (!collection) throw auditError(404, "audit_scope_not_found", "The requested collection does not exist.");
    return {
      public: { type, value },
      collectionIds: [value],
      documentIds: allDocumentIds.filter((id) => store.documents.get(id)?.collection_id === value),
      batchIds: allBatchIds.filter((id) => store.batches.get(id)?.collection_id === value),
      queryIds: allQueryIds.filter((id) => {
        const run = store.queryRuns.get(id);
        return (run?.collection_ids ?? []).includes(value) || (run?.citations ?? []).some((citation) => store.documents.get(citation.document_id)?.collection_id === value);
      }),
      generationProjectIds: allGenerationProjectIds.filter((id) => (store.generationProjects.get(id)?.corpus ?? []).includes(value))
    };
  }
  throw auditError(400, "invalid_audit_scope", "Audit scope must target the current workspace, a collection, a batch, a document, a question, or a generation project.");
}

function authorizeScope(scope, includeContent, justification, authorization) {
  if (!authorization) {
    if (includeContent) throw auditError(403, "content_export_not_authorized", "Document content export requires explicit collection ACLs.");
    return;
  }
  const metadataCollections = new Set(authorization.metadata_collection_ids ?? []);
  const deniedMetadata = scope.collectionIds.filter((collectionId) => !metadataCollections.has(collectionId));
  if (deniedMetadata.length) {
    throw auditError(403, "audit_scope_access_denied", "The audit scope contains a collection not authorized for metadata export.");
  }
  if (!includeContent) return;
  if (justification.length < 12) {
    throw auditError(400, "content_export_justification_required", "Content export requires a justification of at least 12 characters.");
  }
  const contentCollections = new Set(authorization.content_collection_ids ?? []);
  const deniedContent = scope.collectionIds.filter((collectionId) => !contentCollections.has(collectionId));
  if (deniedContent.length) {
    throw auditError(403, "content_export_not_authorized", "Document content export is not authorized for every collection in the scope.");
  }
}

function requireSubject(map, id, label) {
  const subject = map.get(id);
  if (!subject) throw auditError(404, "audit_scope_not_found", `The requested ${label} does not exist.`);
  return subject;
}

async function writeArtifactAtomically(directory, fileName, archive) {
  await mkdir(directory, { recursive: true });
  const finalPath = join(directory, fileName);
  const temporaryPath = `${finalPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, archive, { mode: 0o600, flag: "wx" });
    await link(temporaryPath, finalPath);
    await rm(temporaryPath, { force: true });
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

function fileMetadata(path, data) {
  return {
    size: data.length,
    sha256: digest(data),
    media_type: path.endsWith(".json") ? "application/json" : path.endsWith(".jsonl") ? "application/x-ndjson" : "text/plain",
    sensitivity: path === "README.txt" ? "public-metadata" : path.startsWith("content/") ? "restricted-content" : "internal-metadata"
  };
}

function parseJsonEntry(entries, path) {
  const value = entries.get(path);
  if (!value) throw new Error(`Required entry missing: ${path}`);
  return JSON.parse(value.toString("utf8"));
}

function parseChecksums(value) {
  if (!value) throw new Error("Required entry missing: checksums.sha256");
  const checksums = new Map();
  for (const line of value.toString("utf8").trim().split("\n").filter(Boolean)) {
    const match = line.match(/^([a-f0-9]{64})  ([A-Za-z0-9._/-]+)$/);
    if (!match) throw new Error("Invalid checksums.sha256 format.");
    if (checksums.has(match[2])) throw new Error(`Duplicate checksum path: ${match[2]}`);
    checksums.set(match[2], match[1]);
  }
  return checksums;
}

function containsProhibitedMaterial(entries) {
  const prohibitedKey = /"(?:api_key|access_token|refresh_token|password|secret_ref|secret_fingerprint)"\s*:/i;
  const absoluteWindowsPath = /[A-Za-z]:[\\/](?:[^\s"']+)/;
  return entries.some(({ path, data }) => {
    if (path.startsWith("content/")) return false;
    const text = data.toString("utf8");
    return prohibitedKey.test(text) || absoluteWindowsPath.test(text) || /BEGIN (?:RSA |EC )?PRIVATE KEY/.test(text);
  });
}

function safeStorageReference(value) {
  const reference = normalizeText(value);
  if (!reference || reference.startsWith("/") || /^[a-z]:[\\/]/i.test(reference) || reference.includes("..")) return null;
  return reference.replaceAll("\\", "/");
}

function sanitizeForAudit(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map((item) => sanitizeForAudit(item));
  if (typeof value !== "object") {
    if (typeof value === "string" && (/^[a-z]:[\\/]/i.test(value) || value.startsWith("/"))) return "[redacted-local-path]";
    return value;
  }
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (/^(api_key|access_token|refresh_token|password|secret_ref|secret_fingerprint)$/i.test(key)) continue;
    output[key] = sanitizeForAudit(item);
  }
  return output;
}

function jsonBytes(value) {
  return canonicalBuffer(sanitizeForAudit(value));
}

function canonicalBuffer(value) {
  return Buffer.from(`${canonicalJson(value)}\n`, "utf8");
}

function digest(value) {
  return `sha256:${digestHex(value)}`;
}

function digestHex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function expirationDate(generatedAt, requestedDays) {
  const days = Math.min(MAX_EXPIRATION_DAYS, Math.max(1, Number(requestedDays) || 7));
  return new Date(Date.parse(generatedAt) + days * 24 * 60 * 60 * 1000).toISOString();
}

function compareTimestampAndId(left, right) {
  return String(left.at ?? "").localeCompare(String(right.at ?? ""), "en") || String(left.id ?? "").localeCompare(String(right.id ?? ""), "en");
}

function auditError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}
