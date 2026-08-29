import test from "node:test";
import assert from "node:assert/strict";
import { createStore, seedDemoData } from "../store.js";
import {
  addBatchFiles,
  answerQuestion,
  createAuditPackage,
  createBatch,
  planGenerationProject,
  startBatch
} from "../workflows.js";

const headers = () => ({ "idempotency-key": crypto.randomUUID() });

test("batch ingestion creates traceable document versions", () => {
  const store = createStore();
  const batch = createBatch(store, { collection_id: "col_policy", confidentiality: "interne" }, headers());
  addBatchFiles(store, batch.id, { files: [{ name: "contrat-maintenance.pdf", size: 240000 }] }, headers());

  const started = startBatch(store, batch.id, headers());

  assert.equal(started.status, "ready");
  assert.equal(started.events.at(-1).type, "batch.ready");
  assert.equal(store.documents.size, 1);
  const document = [...store.documents.values()][0];
  assert.equal(document.type, "contrat");
  assert.ok(document.version_id.startsWith("ver_"));
  assert.ok(document.source_hash.startsWith("sha256:"));
});

test("identical source hashes are deduplicated across batches", () => {
  const store = createStore();
  const first = createBatch(store, { collection_id: "col_policy" }, headers());
  addBatchFiles(store, first.id, { files: [{ name: "source-a.txt", size: 12, source_hash: "sha256:same" }] }, headers());
  startBatch(store, first.id, headers());

  const second = createBatch(store, { collection_id: "col_policy" }, headers());
  addBatchFiles(store, second.id, { files: [{ name: "source-b.txt", size: 12, source_hash: "sha256:same" }] }, headers());
  startBatch(store, second.id, headers());

  assert.equal(second.files[0].duplicate, true);
  assert.match(second.files[0].warnings[0], /deja present/);
  assert.equal(store.documents.size, 1);
});

test("question workflow abstains when no authorized evidence exists", () => {
  const store = createStore();
  const result = answerQuestion(store, {
    question: "Quel est le contenu ?",
    collection_ids: ["missing"],
    mode: "strict_sources"
  });

  assert.equal(result.status, "abstained");
  assert.equal(result.quality.claim_coverage, 0);
  assert.equal(result.citations.length, 0);
});

test("question workflow returns citations for authorized documents", () => {
  const store = createStore();
  seedDemoData(store);
  const result = answerQuestion(store, {
    question: "Quelles preuves sont disponibles ?",
    collection_ids: ["col_policy"],
    mode: "strict_sources"
  });

  assert.equal(result.status, "answered");
  assert.equal(result.citations.length, 1);
  assert.equal(result.claims[0].status, "supported");
  assert.equal(result.execution.external_call_performed, false);
});

test("question workflow retrieves text extracted from an uploaded source", () => {
  const store = createStore();
  const batch = createBatch(store, { collection_id: "col_policy" }, headers());
  addBatchFiles(store, batch.id, {
    files: [{
      name: "budget-2027.txt",
      size: 128,
      source_hash: "sha256:uploaded",
      object_key: "originals/uploaded.txt",
      extracted_text: "Le budget de maintenance approuve pour 2027 est de 420000 dirhams."
    }]
  }, headers());
  startBatch(store, batch.id, headers());

  const result = answerQuestion(store, {
    question: "Quel est le budget de maintenance 2027 ?",
    collection_ids: ["col_policy"]
  });

  assert.equal(result.status, "answered");
  assert.equal(result.citations.length, 1);
  assert.match(result.citations[0].quote, /420000 dirhams/);
});

test("question citations preserve the extractor page, bbox and method", () => {
  const store = createStore();
  const batch = createBatch(store, { collection_id: "col_policy" }, headers());
  addBatchFiles(store, batch.id, {
    files: [{
      name: "rapport-budget.pdf",
      size: 2048,
      source_hash: "sha256:geometric-source",
      extraction_result: {
        schema_version: "1.0",
        status: "succeeded",
        format: "pdf",
        language: "fr",
        pages: 2,
        text: "Le budget approuve pour 2028 est de 515000 dirhams.",
        segments: [{
          id: "pdf-p2-l4",
          text: "Le budget approuve pour 2028 est de 515000 dirhams.",
          page: 2,
          bbox: { x0: 0.12, y0: 0.2, x1: 0.78, y1: 0.24 },
          locator: { type: "page", page: 2, line: 4 },
          source: "native_pdf_text",
          confidence: 0.99
        }],
        figures: [],
        stamps: [],
        warnings: [],
        quality: { extraction_confidence: 0.99, text_coverage: 1, ocr_required: false, review_required: false },
        engine: { name: "dossier-local-extractor", version: "1.0", backend: "pdfplumber", offline: true },
        stats: { characters: 56, segments: 1, figures: 0, stamps: 0 }
      }
    }]
  }, headers());
  startBatch(store, batch.id, headers());

  const result = answerQuestion(store, {
    question: "Quel budget a ete approuve pour 2028 ?",
    collection_ids: ["col_policy"]
  });

  assert.equal(result.citations[0].page, 2);
  assert.deepEqual(result.citations[0].bbox, { x0: 0.12, y0: 0.2, x1: 0.78, y1: 0.24 });
  assert.equal(result.citations[0].extraction_method, "native_pdf_text");
  assert.equal(result.citations[0].segment_id, "pdf-p2-l4");
  assert.match(result.citations[0].label, /p\. 2/);
});

test("retrieval excludes documents that contradict a requested numeric value", () => {
  const store = createStore();
  store.documents.set("doc_old", retrievalDocument(
    "doc_old", "Budget 2027", "Le budget de maintenance approuve est de 420000 dirhams."
  ));
  store.documents.set("doc_current", retrievalDocument(
    "doc_current", "Budget 2028", "Approved maintenance budget: 620000 MAD."
  ));

  const result = answerQuestion(store, {
    question: "What is the approved maintenance budget of 620000 MAD?",
    collection_ids: ["col_policy"]
  });

  assert.equal(result.status, "answered");
  assert.equal(result.citations.length, 1);
  assert.equal(result.citations[0].document_id, "doc_current");
  assert.doesNotMatch(result.answer_markdown, /420000/);
});

test("retrieval supports Arabic questions and preserves OCR provenance", () => {
  const store = createStore();
  const document = retrievalDocument(
    "doc_arabic",
    "ميزانية الصيانة 2028",
    "ميزانية الصيانة المعتمدة لسنة 2028"
  );
  document.language = "ar";
  document.segments = [{
    id: "ocr-ar-p1-l1",
    text: "ميزانية الصيانة المعتمدة لسنة 2028",
    page: 1,
    bbox: { x0: 0.2, y0: 0.25, x1: 0.8, y1: 0.35 },
    locator: { type: "page", page: 1, line: 1 },
    source: "tesseract_ocr",
    confidence: 0.93
  }];
  store.documents.set(document.id, document);

  const result = answerQuestion(store, {
    question: "ما هي ميزانية الصيانة المعتمدة لسنة 2028؟",
    collection_ids: ["col_policy"]
  });

  assert.equal(result.status, "answered");
  assert.equal(result.citations.length, 1);
  assert.match(result.citations[0].quote, /ميزانية الصيانة/);
  assert.equal(result.citations[0].extraction_method, "tesseract_ocr");
  assert.deepEqual(result.citations[0].bbox, { x0: 0.2, y0: 0.25, x1: 0.8, y1: 0.35 });
});

test("normalized names keep the source format when stems are identical", () => {
  const store = createStore();
  const batch = createBatch(store, { collection_id: "col_policy" }, headers());
  addBatchFiles(store, batch.id, {
    files: [
      { name: "scan-budget.pdf", size: 50, source_hash: "sha256:name-pdf" },
      { name: "scan-budget.png", size: 50, source_hash: "sha256:name-png" }
    ]
  }, headers());
  startBatch(store, batch.id, headers());

  const names = [...store.documents.values()].map((document) => document.display_name);
  assert.equal(new Set(names).size, 2);
  assert.ok(names.some((name) => name.endsWith("_pdf")));
  assert.ok(names.some((name) => name.endsWith("_png")));
});

test("generation planning marks sections without evidence", () => {
  const store = createStore();
  const project = planGenerationProject(store, store.generationProjects.set("gen_demo", {
    id: "gen_demo",
    title: "Demo",
    status: "brief",
    corpus: ["col_policy"],
    objective: "Demo",
    audience: "metier",
    language: "fr",
    sections: [],
    coverage: []
  }).get("gen_demo").id);

  assert.equal(project.status, "plan");
  assert.ok(project.coverage.some((item) => item.missing_sources));
});

test("audit package contains manifest checksums and signature", async (t) => {
  const store = createStore();
  seedDemoData(store);
  const auditPackage = await createAuditPackage(store, { include_content: false });
  t.after(async () => {
    const { rm } = await import("node:fs/promises");
    await rm(new URL(`../data/audit-packages/${auditPackage.artifact.file_name}`, import.meta.url), { force: true });
  });

  assert.equal(auditPackage.status, "available");
  assert.equal(auditPackage.signature.algorithm, "Ed25519");
  assert.ok(auditPackage.manifest.seal_files.some((file) => file.path === "manifest.json"));
  assert.match(auditPackage.artifact.sha256, /^sha256:[a-f0-9]{64}$/);
});

function retrievalDocument(id, displayName, text) {
  return {
    id,
    display_name: displayName,
    type: "rapport",
    version_id: `ver_${id}`,
    collection_id: "col_policy",
    language: "fr",
    pages: 1,
    quality: 0.99,
    classification: "interne",
    status: "ready",
    owner: "demo.user",
    imported_at: new Date().toISOString(),
    source_hash: `sha256:${id}`,
    source_object_key: null,
    text_content: text,
    segments: [],
    warnings: [],
    stamps: [],
    transcript: []
  };
}
