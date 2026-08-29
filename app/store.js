import { makeId, nowIso } from "./domain.js";
import { createAuthorizationSeed } from "./authorization.js";

export function createStore() {
  const createdAt = nowIso();
  const authorization = createAuthorizationSeed();
  return {
    tenants: [{ id: "tenant_demo", name: "Organisation pilote" }],
    users: authorization.users,
    roles: authorization.roles,
    collectionGrants: authorization.collectionGrants,
    collections: [
      { id: "col_policy", name: "Politiques internes", confidentiality: "interne", languages: ["fr", "en", "ar"], documents: 0 },
      { id: "col_ops", name: "Operations", confidentiality: "restreint", languages: ["fr"], documents: 0 }
    ],
    batches: new Map(),
    documents: new Map(),
    queryRuns: new Map(),
    generationProjects: new Map(),
    connectors: new Map(),
    idempotencyRecords: new Map(),
    aiRuntime: {
      mode: "offline_strict",
      network_egress: "blocked",
      require_job_confirmation: false,
      telemetry_enabled: false,
      updated_at: createdAt
    },
    aiProviders: new Map([
      ["ollama_local", {
        id: "ollama_local",
        name: "Ollama local",
        kind: "local",
        enabled: true,
        configured: true,
        status: "ready",
        endpoint: "http://127.0.0.1:11434",
        default_model: "qwen3-local",
        capabilities: ["chat", "embedding", "vision"],
        secret_ref: null,
        updated_at: createdAt
      }],
      ["openai", {
        id: "openai",
        name: "OpenAI",
        kind: "cloud",
        enabled: false,
        configured: false,
        status: "not_configured",
        endpoint: "https://api.openai.com/v1",
        default_model: "",
        capabilities: ["chat", "embedding", "vision", "image"],
        secret_ref: null,
        updated_at: createdAt
      }],
      ["gemini", {
        id: "gemini",
        name: "Google Gemini",
        kind: "cloud",
        enabled: false,
        configured: false,
        status: "not_configured",
        endpoint: "https://generativelanguage.googleapis.com",
        default_model: "",
        capabilities: ["chat", "embedding", "vision", "image"],
        secret_ref: null,
        updated_at: createdAt
      }]
    ]),
    secretVault: new Map(),
    auditPackages: new Map(),
    policyReleases: [
      { id: "pol_ocr", name: "OCR multilingue", status: "active", revision: 3, updated_at: nowIso() },
      { id: "pol_export", name: "Export audit", status: "draft", revision: 1, updated_at: nowIso() }
    ],
    auditEvents: [],
    persistence: {
      backend: "memory",
      schema_version: 1,
      restored: false,
      restored_at: null,
      last_saved_at: null,
      last_error: null
    }
  };
}

export const store = createStore();

export function seedDemoData(targetStore = store) {
  const docId = makeId("doc");
  const versionId = makeId("ver");
  targetStore.documents.set(docId, {
    id: docId,
    display_name: "Procedure controle qualite documentaire.pdf",
    type: "procedure",
    version_id: versionId,
    collection_id: "col_policy",
    language: "fr",
    pages: 18,
    quality: 0.93,
    classification: "interne",
    status: "ready",
    owner: "admin@example.local",
    imported_at: nowIso(),
    source_hash: "sha256:demo",
    source_object_key: "demo/procedure-controle-qualite.pdf",
    text_content: "Procedure de controle qualite documentaire. Les preuves sont conservees avec leur version, leur page et leur empreinte. Toute information insuffisamment sourcee doit etre signalee a l'utilisateur.",
    warnings: [],
    stamps: [
      { id: makeId("stamp"), page: 4, text: "Cachet service qualite", confidence: 0.84, review_status: "needs_review" }
    ],
    transcript: []
  });
  targetStore.collections[0].documents += 1;
}
