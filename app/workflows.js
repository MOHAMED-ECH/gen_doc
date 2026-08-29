import {
  BATCH_STEPS,
  buildCitation,
  classifyFile,
  estimateQuality,
  makeId,
  normalizeText,
  nowIso,
  sha256
} from "./domain.js";
import { appendAudit } from "./audit.js";
import { buildAuditPackage, verifyAuditPackageArtifact } from "./audit-packages.js";
import { resolveAiRoute } from "./ai-providers.js";

export function requireIdempotency(headers) {
  const key = headers["idempotency-key"];
  if (!key) {
    const error = new Error("Idempotency-Key header is required for this operation.");
    error.status = 400;
    error.code = "idempotency_key_required";
    throw error;
  }
  return key;
}

export function createBatch(store, payload, headers, actorId = "demo.user") {
  const key = requireIdempotency(headers);
  const idempotencyIndex = getIdempotencyIndex(store);
  const existing = idempotencyIndex.get(`batch:${key}`);
  if (existing) return store.batches.get(existing);

  const batch = {
    id: makeId("batch"),
    collection_id: payload.collection_id ?? "col_policy",
    confidentiality: payload.confidentiality ?? "interne",
    status: "received",
    current_step: "received",
    files: [],
    counters: { files: 0, pages: 0, warnings: 0 },
    created_at: nowIso(),
    updated_at: nowIso(),
    events: []
  };
  store.batches.set(batch.id, batch);
  idempotencyIndex.set(`batch:${key}`, batch.id);
  appendAudit(store, "batch.created", { type: "ingestion_batch", id: batch.id }, actorId);
  return batch;
}

export function addBatchFiles(store, batchId, payload, headers, actorId = "demo.user") {
  const key = requireIdempotency(headers);
  const idempotencyIndex = getIdempotencyIndex(store);
  const operationKey = `batch-files:${batchId}:${key}`;
  if (idempotencyIndex.has(operationKey)) return getBatch(store, batchId);
  const batch = getBatch(store, batchId);
  const files = Array.isArray(payload.files) ? payload.files : [];
  for (const input of files) {
    const name = normalizeText(input.name);
    if (!name) continue;
    const size = Number(input.size ?? 0);
    const hash = input.source_hash ?? sha256(`${name}:${size}:${input.last_modified ?? ""}`);
    const existingDocument = [...store.documents.values()].find((document) =>
      document.collection_id === batch.collection_id && document.source_hash === hash);
    const duplicate = batch.files.some((file) => file.source_hash === hash) || Boolean(existingDocument);
    const extractionWarnings = Array.isArray(input.extraction_result?.warnings)
      ? input.extraction_result.warnings.map((warning) => normalizeText(warning.message)).filter(Boolean)
      : [];
    batch.files.push({
      id: makeId("file"),
      name,
      size,
      mime_type: input.mime_type ?? "application/octet-stream",
      source_hash: hash,
      object_key: input.object_key ?? null,
      extracted_text: normalizeText(input.extracted_text).slice(0, 250_000),
      extraction_result: input.extraction_result ?? null,
      duplicate,
      duplicate_of_document_id: existingDocument?.id ?? null,
      status: duplicate ? "duplicate_detected" : "queued",
      warnings: [
        ...(duplicate ? [existingDocument ? "Original identique deja present dans le corpus" : "Doublon probable dans le lot"] : []),
        ...extractionWarnings
      ]
    });
  }
  batch.counters.files = batch.files.length;
  batch.counters.warnings = batch.files.flatMap((file) => file.warnings).length;
  batch.updated_at = nowIso();
  appendAudit(store, "batch.files_added", { type: "ingestion_batch", id: batch.id }, actorId, {
    metadata: { count: files.length }
  });
  idempotencyIndex.set(operationKey, batch.id);
  return batch;
}

export function startBatch(store, batchId, headers, actorId = "demo.user") {
  const key = requireIdempotency(headers);
  const idempotencyIndex = getIdempotencyIndex(store);
  const existing = idempotencyIndex.get(`start:${batchId}:${key}`);
  if (existing) return store.batches.get(batchId);

  const batch = getBatch(store, batchId);
  batch.status = "processing";
  batch.events = [];

  for (const [index, step] of BATCH_STEPS.entries()) {
    const progress = Math.round(((index + 1) / BATCH_STEPS.length) * 100);
    batch.current_step = step;
    batch.events.push({
      id: makeId("bevt"),
      type: `batch.${step}`,
      at: nowIso(),
      progress,
      message: labelStep(step)
    });
  }

  materializeDocuments(store, batch);
  batch.status = "ready";
  batch.current_step = "ready";
  batch.updated_at = nowIso();
  idempotencyIndex.set(`start:${batchId}:${key}`, batch.id);
  appendAudit(store, "batch.started", { type: "ingestion_batch", id: batch.id }, actorId);
  return batch;
}

export function answerQuestion(store, payload, actorId = "demo.user") {
  const question = normalizeText(payload.question);
  const queryTokens = tokenize(question);
  const documents = [...store.documents.values()].filter((doc) => {
    if (payload.collection_ids?.length && !payload.collection_ids.includes(doc.collection_id)) return false;
    if (payload.filters?.document_types?.length && !payload.filters.document_types.includes(doc.type)) return false;
    return doc.status === "ready";
  });

  const scored = documents
    .map((document) => ({ document, score: scoreDocument(document, queryTokens) }))
    .filter((result) => result.score > 0)
    .sort((left, right) => right.score - left.score);
  const topScore = scored[0]?.score ?? 0;
  const minimumScore = queryTokens.length >= 4
    ? Math.max(2, Math.ceil(queryTokens.length * 0.4), Math.ceil(topScore * 0.6))
    : 1;
  const ranked = scored
    .filter(({ document, score }) => score >= minimumScore && containsRequiredTokens(document, queryTokens))
    .slice(0, 3);
  const citations = ranked.map(({ document }) => {
    const evidence = findEvidence(document, queryTokens);
    return buildCitation(document, evidence.page ?? 1, evidence.quote, evidence);
  });
  const supported = citations.length > 0;
  const route = resolveAiRoute(store, "chat");
  const run = {
    id: makeId("query"),
    status: supported ? "answered" : "abstained",
    question,
    requested_by: actorId,
    collection_ids: payload.collection_ids ?? [],
    mode: payload.mode ?? "strict_sources",
    answer_markdown: supported
      ? `Synthese extractive locale : ${citations.map((citation) => citation.quote).join(" ")}`
      : "Information non trouvee dans le corpus autorise.",
    claims: supported
      ? [{ id: "c1", text: "Des passages correspondant aux termes de la question ont ete retrouves.", status: "supported", citation_ids: citations.map((c) => c.id) }]
      : [{ id: "c1", text: "Aucune affirmation factuelle n'est publiee sans preuve.", status: "unsupported", citation_ids: [] }],
    citations,
    missing_information: supported ? [] : ["Aucune preuve recevable ne correspond aux filtres."],
    conflicts: [],
    quality: { claim_coverage: supported ? 1 : 0, review_required: !supported },
    execution: {
      ...route,
      engine: "local_lexical_extract",
      external_call_performed: false
    },
    created_at: nowIso()
  };
  store.queryRuns.set(run.id, run);
  appendAudit(store, "question.answered", { type: "query_run", id: run.id }, actorId);
  return run;
}

const STOP_WORDS = new Set([
  "alors", "avec", "avoir", "cette", "dans", "des", "elle", "elles", "est", "ils", "les", "leur",
  "leurs", "mais", "nous", "pour", "quelles", "quels", "quoi", "sont", "sur", "une", "vous",
  "what", "the", "this", "that", "which", "with", "from", "into", "does"
]);

function tokenize(value) {
  return normalizeText(value)
    .toLocaleLowerCase("fr")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 2 && !STOP_WORDS.has(token));
}

function scoreDocument(document, queryTokens) {
  if (!queryTokens.length) return 0;
  const haystack = tokenize([
    document.display_name,
    document.type,
    document.text_content,
    ...(document.transcript ?? []).map((segment) => segment.text),
    ...(document.stamps ?? []).map((stamp) => stamp.text)
  ].join(" "));
  const counts = new Map();
  for (const token of haystack) counts.set(token, (counts.get(token) ?? 0) + 1);
  return queryTokens.reduce((score, token) => score + Math.min(counts.get(token) ?? 0, 4), 0);
}

function containsRequiredTokens(document, queryTokens) {
  const required = queryTokens.filter((token) => /^\d{4,}$/.test(token));
  if (!required.length) return true;
  const tokens = new Set(tokenize([
    document.display_name,
    document.text_content,
    ...(document.transcript ?? []).map((segment) => segment.text)
  ].join(" ")));
  return required.every((token) => tokens.has(token));
}

function findEvidence(document, queryTokens) {
  const segments = Array.isArray(document.segments) ? document.segments : [];
  const rankedSegments = segments
    .map((segment) => ({ segment, score: scoreText(segment.text, queryTokens) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score);
  if (rankedSegments.length) {
    const segment = rankedSegments[0].segment;
    return {
      quote: cropEvidence(segment.text, queryTokens),
      page: segment.page,
      bbox: segment.bbox ?? null,
      locator: segment.locator ?? null,
      extraction_method: segment.source ?? "unknown",
      confidence: segment.confidence ?? null,
      segment_id: segment.id ?? null
    };
  }
  const source = normalizeText(document.text_content)
    || normalizeText(document.transcript?.map((segment) => segment.text).join(" "))
    || normalizeText(document.stamps?.map((stamp) => stamp.text).join(" "))
    || document.display_name;
  return {
    quote: cropEvidence(source, queryTokens),
    page: 1,
    bbox: null,
    locator: { type: "document", document_id: document.id },
    extraction_method: "document_text_fallback",
    confidence: null,
    segment_id: null
  };
}

function cropEvidence(source, queryTokens) {
  const normalizedSource = normalizeText(source);
  const lower = normalizedSource.toLocaleLowerCase("fr").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const index = queryTokens.map((token) => lower.indexOf(token)).find((position) => position >= 0) ?? 0;
  const start = Math.max(0, index - 80);
  const end = Math.min(normalizedSource.length, index + 260);
  return `${start > 0 ? "..." : ""}${normalizedSource.slice(start, end)}${end < normalizedSource.length ? "..." : ""}`;
}

function scoreText(text, queryTokens) {
  const tokens = tokenize(text);
  const counts = new Map();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return queryTokens.reduce((score, token) => score + Math.min(counts.get(token) ?? 0, 4), 0);
}

export function createGenerationProject(store, payload, actorId = "demo.user") {
  const project = {
    id: makeId("gen"),
    title: normalizeText(payload.title) || "Nouveau livrable",
    status: "brief",
    corpus: payload.collection_ids ?? ["col_policy"],
    objective: normalizeText(payload.objective),
    audience: normalizeText(payload.audience) || "lecteur metier",
    language: payload.language ?? "fr",
    requested_by: actorId,
    sections: [],
    coverage: [],
    created_at: nowIso()
  };
  store.generationProjects.set(project.id, project);
  appendAudit(store, "generation.created", { type: "generation_project", id: project.id }, actorId);
  return project;
}

export function planGenerationProject(store, projectId, actorId = "demo.user") {
  const project = getProject(store, projectId);
  project.status = "plan";
  project.sections = ["Contexte", "Constats sources", "Risques et limites", "Recommandations", "Annexes de preuve"].map((title, index) => ({
    id: makeId("sec"),
    order: index + 1,
    title,
    status: index < 2 ? "ready_to_draft" : "needs_evidence",
    evidence_count: index < 2 ? 2 : 0
  }));
  project.coverage = project.sections.map((section) => ({
    section_id: section.id,
    expected_questions: [`Quelles preuves soutiennent ${section.title.toLowerCase()} ?`],
    missing_sources: section.evidence_count === 0
  }));
  appendAudit(store, "generation.planned", { type: "generation_project", id: project.id }, actorId);
  return project;
}

export async function createAuditPackage(store, payload, options = {}) {
  const auditPackage = await buildAuditPackage(store, payload, options);
  store.auditPackages.set(auditPackage.id, auditPackage);
  appendAudit(store, "audit_package.available", { type: "audit_package", id: auditPackage.id }, options.actor?.id ?? "demo.user", {
    metadata: {
      scope: auditPackage.scope,
      archive_sha256: auditPackage.artifact.sha256,
      content_included: auditPackage.include_content
    }
  });
  return auditPackage;
}

export async function verifyAuditPackage(store, packageId, options = {}) {
  const auditPackage = requireAuditPackage(store, packageId);
  const verification = await verifyAuditPackageArtifact(auditPackage, options);
  auditPackage.verification = verification;
  appendAudit(store, "audit_package.verified", { type: "audit_package", id: auditPackage.id }, options.actor?.id ?? "demo.user", {
    metadata: { status: verification.status, downloadable: verification.downloadable }
  });
  return verification;
}

export function revokeAuditPackage(store, packageId, payload = {}, actorId = "demo.user") {
  const auditPackage = requireAuditPackage(store, packageId);
  const justification = normalizeText(payload.justification);
  if (justification.length < 8) {
    const error = new Error("A revocation justification of at least 8 characters is required.");
    error.status = 400;
    error.code = "audit_revocation_justification_required";
    throw error;
  }
  if (auditPackage.status !== "revoked") {
    auditPackage.status = "revoked";
    auditPackage.revoked_at = nowIso();
    auditPackage.revocation_justification = justification;
    appendAudit(store, "audit_package.revoked", { type: "audit_package", id: auditPackage.id }, actorId, {
      metadata: { justification }
    });
  }
  return auditPackage;
}

export function recordAuditPackageDownload(store, packageId, actorId = "demo.user") {
  const auditPackage = requireAuditPackage(store, packageId);
  appendAudit(store, "audit_package.downloaded", { type: "audit_package", id: auditPackage.id }, actorId, {
    metadata: { archive_sha256: auditPackage.artifact.sha256 }
  });
  return auditPackage;
}

function requireAuditPackage(store, packageId) {
  const auditPackage = store.auditPackages.get(packageId);
  if (auditPackage) return auditPackage;
  const error = new Error("Audit package not found.");
  error.status = 404;
  error.code = "audit_package_not_found";
  throw error;
}

function materializeDocuments(store, batch) {
  for (const file of batch.files.filter((item) => item.status !== "duplicate_detected")) {
    const documentId = makeId("doc");
    const versionId = makeId("ver");
    const extraction = file.extraction_result;
    const extractedConfidence = Number(extraction?.quality?.extraction_confidence);
    const quality = Number.isFinite(extractedConfidence) ? extractedConfidence : estimateQuality(file);
    const reviewRequired = extraction?.quality?.review_required ?? quality < 0.8;
    const extractionWarnings = Array.isArray(extraction?.warnings)
      ? extraction.warnings.map((warning) => normalizeText(warning.message)).filter(Boolean)
      : [];
    const document = {
      id: documentId,
      display_name: proposeName(file),
      type: classifyFile(file),
      version_id: versionId,
      collection_id: batch.collection_id,
      language: extraction?.language && extraction.language !== "und" ? extraction.language : "und",
      pages: Math.max(1, Number(extraction?.pages) || Math.ceil(file.size / 120000)),
      quality,
      classification: batch.confidentiality,
      status: reviewRequired ? "needs_review" : "ready",
      owner: "demo.user",
      imported_at: nowIso(),
      source_hash: file.source_hash,
      source_object_key: file.object_key,
      text_content: extraction?.text || file.extracted_text,
      segments: extraction?.segments ?? [],
      figures: extraction?.figures ?? [],
      warnings: [...new Set([
        ...extractionWarnings,
        ...(reviewRequired ? ["Controle humain recommande"] : [])
      ])],
      stamps: extraction?.stamps ?? [],
      extraction: extraction ? {
        schema_version: extraction.schema_version,
        status: extraction.status,
        format: extraction.format,
        engine: extraction.engine,
        quality: extraction.quality,
        stats: extraction.stats
      } : null,
      transcript: /\.(mp3|mp4|wav|m4a|mov)$/i.test(file.name)
        ? [{ start_ms: 0, end_ms: 4200, speaker: "S1", text: "Segment de transcription prototype.", confidence: 0.78 }]
        : []
    };
    store.documents.set(documentId, document);
    file.status = document.status;
    file.document_id = documentId;
    file.extraction_status = extraction?.status ?? "metadata_only";
  }
  batch.counters.pages = batch.files.reduce((sum, file) => {
    const document = file.document_id ? store.documents.get(file.document_id) : null;
    return sum + (document?.pages ?? 0);
  }, 0);
  const collection = store.collections.find((item) => item.id === batch.collection_id);
  if (collection) collection.documents = [...store.documents.values()].filter((doc) => doc.collection_id === collection.id).length;
}

function proposeName(file) {
  const date = new Date().toISOString().slice(0, 10);
  const stem = file.name.replace(/\.[^.]+$/, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
  const format = file.name.match(/\.([a-z0-9]{1,10})$/i)?.[1]?.toLowerCase() ?? "bin";
  return `${date}_${classifyFile(file)}_${stem}_${format}`;
}

function labelStep(step) {
  return {
    received: "Lot recu",
    quarantined: "Originaux securises",
    inventoried: "Inventaire et formats controles",
    extracted: "Texte, pages et metadonnees extraits",
    quality_checked: "Controle qualite applique",
    classified: "Classification proposee",
    named: "Nommage normalise propose",
    segmented: "Chunks avec provenance construits",
    indexed: "Index hybride mis a jour",
    evaluated: "Evaluation et seuils verifies",
    ready: "Lot pret"
  }[step];
}

function getBatch(store, id) {
  const batch = store.batches.get(id);
  if (!batch) {
    const error = new Error("Batch not found.");
    error.status = 404;
    error.code = "batch_not_found";
    throw error;
  }
  return batch;
}

function getProject(store, id) {
  const project = store.generationProjects.get(id);
  if (!project) {
    const error = new Error("Generation project not found.");
    error.status = 404;
    error.code = "generation_project_not_found";
    throw error;
  }
  return project;
}

function getIdempotencyIndex(store) {
  if (!(store.idempotencyRecords instanceof Map)) store.idempotencyRecords = new Map();
  return store.idempotencyRecords;
}
