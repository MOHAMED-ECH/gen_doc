import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { problem } from "./domain.js";
import {
  configureAiProvider,
  getAiRuntime,
  listAiProviders,
  setAiProviderEnabled,
  updateAiRuntime,
  validateAiProvider
} from "./ai-providers.js";
import { seedDemoData, store } from "./store.js";
import { persistUploadedFiles } from "./object-store.js";
import { getPersistenceStatus, persistStore, restoreStore } from "./persistence.js";
import { getExtractionCapabilities, refreshExtractionCapabilities } from "./document-extractor.js";
import { readAuditPackageArtifact } from "./audit-packages.js";
import {
  accessOverview,
  authenticateRequest,
  canAccessCollection,
  collectionIdsForPermission,
  decideContentExportRequest,
  decidePrivilegedRoleRequest,
  requireCollectionPermission,
  requireEveryCollection,
  requireGlobalPermission,
  revokeCollectionGrant,
  updateIdentityAccess,
  upsertCollectionGrant
} from "./authorization.js";
import {
  addBatchFiles,
  answerQuestion,
  createAuditPackage,
  createBatch,
  createGenerationProject,
  planGenerationProject,
  recordAuditPackageDownload,
  revokeAuditPackage,
  startBatch,
  verifyAuditPackage
} from "./workflows.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const publicDir = join(__dirname, "public");
const lucideFile = join(__dirname, "node_modules", "lucide", "dist", "umd", "lucide.min.js");
const port = Number(process.env.PORT ?? 5173);

const restored = await restoreStore(store);
if (!restored) {
  seedDemoData(store);
  await persistStore(store);
}

const server = createServer(async (req, res) => {
  const correlationId = req.headers["x-correlation-id"] ?? crypto.randomUUID();
  res.setHeader("X-Correlation-Id", correlationId);

  try {
    if (req.url?.startsWith("/api/v1")) {
      await handleApi(req, res, correlationId);
      return;
    }
    await serveStatic(req, res);
  } catch (error) {
    sendJson(res, error.status ?? 500, problem(
      error.status ?? 500,
      error.code ?? "internal_error",
      error.status === 404 ? "Not found" : "Request failed",
      error.message ?? "Unexpected server error.",
      correlationId
    ));
  }
});

server.listen(port, () => {
  console.log(`IA documentaire MVP running on http://localhost:${port} (${restored ? "state restored" : "state initialized"})`);
});

async function handleApi(req, res, correlationId) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const path = url.pathname;
  const method = req.method ?? "GET";

  if (method === "GET" && path === "/api/v1/health") {
    return sendJson(res, 200, { status: "ok", correlation_id: correlationId, storage: getPersistenceStatus(store) });
  }
  const actor = authenticateRequest(store, req.headers);
  if (method === "GET" && path === "/api/v1/session") return sendJson(res, 200, actor);
  if (method === "GET" && path === "/api/v1/collections") return sendJson(res, 200, visibleCollections(actor));
  if (method === "GET" && path === "/api/v1/batches") return sendJson(res, 200, visibleBatches(actor));
  if (method === "GET" && path === "/api/v1/documents") return sendJson(res, 200, visibleDocuments(actor));
  if (method === "GET" && path === "/api/v1/dashboard") return sendJson(res, 200, buildDashboard(actor));
  if (method === "GET" && path === "/api/v1/audit-events") {
    requireGlobalPermission(actor, "audit.read");
    return sendJson(res, 200, visibleAuditEvents(actor));
  }
  if (method === "GET" && path === "/api/v1/admin/access-overview") {
    return sendJson(res, 200, accessOverview(store, actor));
  }
  const identityAccessMatch = path.match(/^\/api\/v1\/admin\/users\/([^/]+)\/access$/);
  if (method === "PATCH" && identityAccessMatch) {
    return sendPersisted(res, 200, updateIdentityAccess(store, decodeURIComponent(identityAccessMatch[1]), await readJson(req), actor));
  }
  const privilegedRoleDecisionMatch = path.match(/^\/api\/v1\/admin\/users\/([^/]+)\/privileged-role-decisions$/);
  if (method === "POST" && privilegedRoleDecisionMatch) {
    return sendPersisted(res, 200, decidePrivilegedRoleRequest(
      store,
      decodeURIComponent(privilegedRoleDecisionMatch[1]),
      await readJson(req),
      actor
    ));
  }
  const collectionGrantUpsertMatch = path.match(/^\/api\/v1\/admin\/collection-grants\/users\/([^/]+)\/collections\/([^/]+)$/);
  if (method === "PUT" && collectionGrantUpsertMatch) {
    return sendPersisted(res, 200, upsertCollectionGrant(
      store,
      decodeURIComponent(collectionGrantUpsertMatch[1]),
      decodeURIComponent(collectionGrantUpsertMatch[2]),
      await readJson(req),
      actor
    ));
  }
  const contentExportDecisionMatch = path.match(/^\/api\/v1\/admin\/collection-grants\/([^/]+)\/content-export-decisions$/);
  if (method === "POST" && contentExportDecisionMatch) {
    return sendPersisted(res, 200, decideContentExportRequest(
      store,
      decodeURIComponent(contentExportDecisionMatch[1]),
      await readJson(req),
      actor
    ));
  }
  const collectionGrantMatch = path.match(/^\/api\/v1\/admin\/collection-grants\/([^/]+)$/);
  if (method === "DELETE" && collectionGrantMatch) {
    return sendPersisted(res, 200, revokeCollectionGrant(
      store,
      decodeURIComponent(collectionGrantMatch[1]),
      await readJson(req),
      actor
    ));
  }
  if (method === "GET" && path === "/api/v1/admin/ai-runtime") {
    requireGlobalPermission(actor, "ai.manage");
    return sendJson(res, 200, getAiRuntime(store));
  }
  if (method === "PATCH" && path === "/api/v1/admin/ai-runtime") {
    requireGlobalPermission(actor, "ai.manage");
    return sendPersisted(res, 200, updateAiRuntime(store, await readJson(req)));
  }
  if (method === "GET" && path === "/api/v1/admin/ai-providers") {
    requireGlobalPermission(actor, "ai.manage");
    return sendJson(res, 200, listAiProviders(store));
  }
  if (method === "GET" && path === "/api/v1/admin/settings/effective") {
    requireGlobalPermission(actor, "policy.read");
    return sendJson(res, 200, {
      tenant_id: "tenant_demo",
      precedence: ["platform", "tenant", "collection"],
      policies: store.policyReleases,
      thresholds: { ocr_min_confidence: 0.8, citation_min_coverage: 0.85, abstention_min_evidence: 1 }
    });
  }
  if (method === "GET" && path === "/api/v1/admin/storage/status") {
    requireGlobalPermission(actor, "identity.read");
    return sendJson(res, 200, getPersistenceStatus(store));
  }
  if (method === "GET" && path === "/api/v1/admin/extraction-runtime") {
    requireGlobalPermission(actor, "model.manage");
    return sendJson(res, 200, await getExtractionCapabilities());
  }
  if (method === "POST" && path === "/api/v1/admin/extraction-runtime/refresh") {
    requireGlobalPermission(actor, "model.manage");
    return sendJson(res, 200, await refreshExtractionCapabilities());
  }

  if (method === "POST" && path === "/api/v1/batches") {
    const payload = await readJson(req);
    const collectionId = payload.collection_id ?? "col_policy";
    requireCollectionPermission(actor, collectionId, "document.ingest");
    return sendPersisted(res, 201, createBatch(store, payload, req.headers, actor.id));
  }

  const batchFilesMatch = path.match(/^\/api\/v1\/batches\/([^/]+)\/files$/);
  if (method === "POST" && batchFilesMatch) {
    const batch = requireBatchForActor(batchFilesMatch[1], actor, "document.ingest");
    const payload = await readJson(req);
    payload.files = await persistUploadedFiles(payload.files);
    return sendPersisted(res, 200, addBatchFiles(store, batch.id, payload, req.headers, actor.id));
  }

  const batchStartMatch = path.match(/^\/api\/v1\/batches\/([^/]+)\/start$/);
  if (method === "POST" && batchStartMatch) {
    const batch = requireBatchForActor(batchStartMatch[1], actor, "document.ingest");
    return sendPersisted(res, 200, startBatch(store, batch.id, req.headers, actor.id));
  }

  const batchEventsMatch = path.match(/^\/api\/v1\/batches\/([^/]+)\/events$/);
  if (method === "GET" && batchEventsMatch) {
    const batch = requireBatchForActor(batchEventsMatch[1], actor, "document.read");
    return sendJson(res, 200, batch.events);
  }

  const batchMatch = path.match(/^\/api\/v1\/batches\/([^/]+)$/);
  if (method === "GET" && batchMatch) {
    const batch = requireBatchForActor(batchMatch[1], actor, "document.read");
    return sendJson(res, 200, batch);
  }

  const documentMatch = path.match(/^\/api\/v1\/documents\/([^/]+)$/);
  if (method === "GET" && documentMatch) {
    const document = store.documents.get(documentMatch[1]);
    if (!document) throw notFound("document_not_found", "Document not found.");
    requireCollectionPermission(actor, document.collection_id, "document.read");
    return sendJson(res, 200, document);
  }

  if (method === "POST" && path === "/api/v1/questions") {
    const payload = await readJson(req);
    payload.collection_ids = authorizeRequestedCollections(actor, payload.collection_ids, "question.ask");
    requireEveryCollection(actor, payload.collection_ids, "document.read");
    return sendPersisted(res, 201, answerQuestion(store, payload, actor.id));
  }

  const questionMatch = path.match(/^\/api\/v1\/questions\/([^/]+)$/);
  if (method === "GET" && questionMatch) {
    const run = store.queryRuns.get(questionMatch[1]);
    if (!run) throw notFound("query_not_found", "Query run not found.");
    if (run.requested_by !== actor.id && !actor.global_permissions.includes("audit.read")) {
      throw forbidden("query_access_denied", "This query run belongs to another identity.");
    }
    requireEveryCollection(actor, run.collection_ids ?? [], "document.read");
    return sendJson(res, 200, run);
  }

  if (method === "POST" && path === "/api/v1/generation-projects") {
    const payload = await readJson(req);
    payload.collection_ids = authorizeRequestedCollections(actor, payload.collection_ids, "generation.create");
    return sendPersisted(res, 201, createGenerationProject(store, payload, actor.id));
  }

  const planMatch = path.match(/^\/api\/v1\/generation-projects\/([^/]+)\/plan$/);
  if (method === "POST" && planMatch) {
    const project = store.generationProjects.get(planMatch[1]);
    if (!project) throw notFound("generation_project_not_found", "Generation project not found.");
    requireEveryCollection(actor, project.corpus ?? [], "generation.create");
    return sendPersisted(res, 200, planGenerationProject(store, planMatch[1], actor.id));
  }

  if (method === "GET" && path === "/api/v1/audit-packages") {
    requireGlobalPermission(actor, "audit.read");
    return sendJson(res, 200, [...store.auditPackages.values()].filter((auditPackage) =>
      canAccessAuditPackage(actor, auditPackage, false)).sort((left, right) =>
      String(right.generated_at).localeCompare(String(left.generated_at), "en")));
  }
  if (method === "POST" && path === "/api/v1/audit-packages") {
    requireGlobalPermission(actor, "audit.export");
    const payload = await readJson(req);
    return sendPersisted(res, 201, await createAuditPackage(store, payload, {
      actor,
      authorization: {
        metadata_collection_ids: collectionIdsForPermission(actor, "audit.metadata"),
        content_collection_ids: collectionIdsForPermission(actor, "audit.content_export")
      }
    }));
  }

  const auditVerifyMatch = path.match(/^\/api\/v1\/audit-packages\/([^/]+)\/verify$/);
  if (method === "POST" && auditVerifyMatch) {
    requireGlobalPermission(actor, "audit.verify");
    requireAuditPackageForActor(auditVerifyMatch[1], actor, false);
    return sendPersisted(res, 200, await verifyAuditPackage(store, auditVerifyMatch[1], { actor }));
  }

  const auditRevokeMatch = path.match(/^\/api\/v1\/audit-packages\/([^/]+)\/revoke$/);
  if (method === "POST" && auditRevokeMatch) {
    requireGlobalPermission(actor, "audit.revoke");
    requireAuditPackageForActor(auditRevokeMatch[1], actor, false);
    return sendPersisted(res, 200, revokeAuditPackage(store, auditRevokeMatch[1], await readJson(req), actor.id));
  }

  const auditDownloadMatch = path.match(/^\/api\/v1\/audit-packages\/([^/]+)\/download$/);
  if (method === "GET" && auditDownloadMatch) {
    requireGlobalPermission(actor, "audit.download");
    requireAuditPackageForActor(auditDownloadMatch[1], actor, true);
    const verification = await verifyAuditPackage(store, auditDownloadMatch[1], { actor });
    if (!verification.downloadable) throw auditDownloadError(verification);
    const auditPackage = recordAuditPackageDownload(store, auditDownloadMatch[1], actor.id);
    await persistStore(store);
    const archive = await readAuditPackageArtifact(auditPackage);
    return sendBinary(res, 200, archive, auditPackage.artifact.media_type, auditPackage.artifact.file_name);
  }

  const auditMatch = path.match(/^\/api\/v1\/audit-packages\/([^/]+)$/);
  if (method === "GET" && auditMatch) {
    requireGlobalPermission(actor, "audit.read");
    const auditPackage = requireAuditPackageForActor(auditMatch[1], actor, false);
    return sendJson(res, 200, auditPackage);
  }

  const providerConfigureMatch = path.match(/^\/api\/v1\/admin\/ai-providers\/([^/]+)\/configure$/);
  if (method === "POST" && providerConfigureMatch) {
    requireGlobalPermission(actor, "ai.manage");
    return sendPersisted(res, 200, configureAiProvider(store, providerConfigureMatch[1], await readJson(req)));
  }

  const providerEnableMatch = path.match(/^\/api\/v1\/admin\/ai-providers\/([^/]+)\/(enable|disable)$/);
  if (method === "POST" && providerEnableMatch) {
    requireGlobalPermission(actor, "ai.manage");
    return sendPersisted(res, 200, setAiProviderEnabled(store, providerEnableMatch[1], providerEnableMatch[2] === "enable"));
  }

  const providerTestMatch = path.match(/^\/api\/v1\/admin\/ai-providers\/([^/]+)\/test$/);
  if (method === "POST" && providerTestMatch) {
    requireGlobalPermission(actor, "ai.manage");
    return sendJson(res, 200, validateAiProvider(store, providerTestMatch[1]));
  }

  throw notFound("route_not_found", "Route not found.");
}

async function readJson(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 20 * 1024 * 1024) {
      const error = new Error("Request body exceeds the 20 MB prototype limit.");
      error.status = 413;
      error.code = "request_too_large";
      throw error;
    }
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks).toString("utf8");
  try {
    return body ? JSON.parse(body) : {};
  } catch {
    const error = new Error("Request body must be valid JSON.");
    error.status = 400;
    error.code = "invalid_json";
    throw error;
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload, null, 2));
}

function sendBinary(res, status, payload, mediaType, fileName) {
  res.writeHead(status, {
    "Content-Type": mediaType,
    "Content-Length": payload.length,
    "Content-Disposition": `attachment; filename="${fileName}"`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(payload);
}

async function sendPersisted(res, status, payload) {
  await persistStore(store);
  return sendJson(res, status, payload);
}

function notFound(code, message) {
  const error = new Error(message);
  error.status = 404;
  error.code = code;
  return error;
}

function forbidden(code, message) {
  const error = new Error(message);
  error.status = 403;
  error.code = code;
  return error;
}

function visibleCollections(actor) {
  return store.collections.filter((collection) =>
    actor.global_permissions.includes("collection.manage") ||
    actor.collection_grants.some((grant) => grant.collection_id === collection.id));
}

function visibleDocuments(actor) {
  const collectionIds = new Set(collectionIdsForPermission(actor, "document.read"));
  return [...store.documents.values()].filter((document) => collectionIds.has(document.collection_id));
}

function visibleBatches(actor) {
  const collectionIds = new Set([
    ...collectionIdsForPermission(actor, "document.read"),
    ...collectionIdsForPermission(actor, "document.ingest")
  ]);
  return [...store.batches.values()].filter((batch) => collectionIds.has(batch.collection_id)).toReversed();
}

function visibleAuditEvents(actor) {
  return store.auditEvents.filter((event) => {
    const collectionIds = auditSubjectCollectionIds(event.subject);
    return collectionIds.every((collectionId) => canAccessCollection(actor, collectionId, "audit.metadata"));
  });
}

function auditSubjectCollectionIds(subject) {
  if (!subject?.id) return [];
  if (subject.type === "document") return [store.documents.get(subject.id)?.collection_id].filter(Boolean);
  if (subject.type === "ingestion_batch") return [store.batches.get(subject.id)?.collection_id].filter(Boolean);
  if (subject.type === "query_run") return store.queryRuns.get(subject.id)?.collection_ids ?? [];
  if (subject.type === "generation_project") return store.generationProjects.get(subject.id)?.corpus ?? [];
  if (subject.type === "audit_package") return store.auditPackages.get(subject.id)?.collection_ids ?? store.collections.map((collection) => collection.id);
  if (subject.type === "collection_grant") return [store.collectionGrants.find((grantItem) => grantItem.id === subject.id)?.collection_id].filter(Boolean);
  return [];
}

function authorizeRequestedCollections(actor, requestedCollectionIds, permission) {
  const collectionIds = Array.isArray(requestedCollectionIds) && requestedCollectionIds.length
    ? requestedCollectionIds
    : collectionIdsForPermission(actor, permission);
  if (!collectionIds.length) throw forbidden("collection_access_denied", `No collection grants provide ${permission}.`);
  return requireEveryCollection(actor, collectionIds, permission);
}

function requireBatchForActor(batchId, actor, permission) {
  const batch = store.batches.get(batchId);
  if (!batch) throw notFound("batch_not_found", "Batch not found.");
  requireCollectionPermission(actor, batch.collection_id, permission);
  return batch;
}

function requireAuditPackageForActor(packageId, actor, includeContent) {
  const auditPackage = store.auditPackages.get(packageId);
  if (!auditPackage) throw notFound("audit_package_not_found", "Audit package not found.");
  if (!canAccessAuditPackage(actor, auditPackage, includeContent)) {
    throw forbidden("audit_package_access_denied", "The audit package contains a collection outside the authorized scope.");
  }
  return auditPackage;
}

function canAccessAuditPackage(actor, auditPackage, includeContent) {
  const collectionIds = auditPackage.collection_ids?.length
    ? auditPackage.collection_ids
    : store.collections.map((collection) => collection.id);
  const permission = includeContent && auditPackage.include_content ? "audit.content_export" : "audit.metadata";
  return collectionIds.every((collectionId) => canAccessCollection(actor, collectionId, permission));
}

function auditDownloadError(verification) {
  const error = new Error(verification.lifecycle_status === "expired"
    ? "Audit package has expired."
    : verification.lifecycle_status === "revoked"
      ? "Audit package has been revoked."
      : "Audit package integrity verification failed.");
  error.status = verification.status === "invalid" ? 409 : 410;
  error.code = verification.status === "invalid" ? "audit_package_invalid" : `audit_package_${verification.lifecycle_status}`;
  return error;
}

async function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === "/favicon.ico") {
    res.writeHead(204, { "Cache-Control": "public, max-age=86400" });
    res.end();
    return;
  }
  if (url.pathname === "/vendor/lucide.js") {
    await stat(lucideFile);
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "public, max-age=31536000, immutable" });
    createReadStream(lucideFile).pipe(res);
    return;
  }
  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = normalize(join(publicDir, requested));
  if (!filePath.startsWith(publicDir)) throw notFound("static_path_forbidden", "Static path forbidden.");
  try {
    await stat(filePath);
  } catch {
    throw notFound("static_file_not_found", "Static file not found.");
  }
  res.writeHead(200, { "Content-Type": contentType(filePath) });
  createReadStream(filePath).pipe(res);
}

function buildDashboard(actor) {
  const documents = visibleDocuments(actor);
  const batches = visibleBatches(actor);
  const ready = documents.filter((document) => document.status === "ready").length;
  const review = documents.filter((document) => document.status === "needs_review").length;
  const averageQuality = documents.length
    ? documents.reduce((sum, document) => sum + document.quality, 0) / documents.length
    : 0;
  return {
    documents: documents.length,
    ready,
    review,
    average_quality: averageQuality,
    batches: batches.length,
    audit_events: actor.global_permissions.includes("audit.read") ? store.auditEvents.length : 0,
    ai_runtime: getAiRuntime(store)
  };
}

function contentType(filePath) {
  return {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml"
  }[extname(filePath)] ?? "application/octet-stream";
}

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await persistStore(store);
  } catch (error) {
    console.error(`Final state save failed during ${signal}:`, error.message);
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
