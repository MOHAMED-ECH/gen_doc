BEGIN;

CREATE SCHEMA IF NOT EXISTS dossier;

CREATE TABLE IF NOT EXISTS dossier.schema_migration (
  version integer PRIMARY KEY,
  name text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dossier.tenant (
  id text PRIMARY KEY,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dossier.app_user (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('platform_admin', 'tenant_admin', 'reviewer', 'contributor', 'reader')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, email)
);

CREATE TABLE IF NOT EXISTS dossier.collection (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  name text NOT NULL,
  confidentiality text NOT NULL,
  languages text[] NOT NULL DEFAULT '{}',
  retention_policy jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE IF NOT EXISTS dossier.source_object (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  sha256 text NOT NULL,
  object_key text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  mime_type text NOT NULL,
  encryption_key_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, sha256)
);

CREATE TABLE IF NOT EXISTS dossier.ingestion_batch (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  collection_id text NOT NULL REFERENCES dossier.collection(id),
  confidentiality text NOT NULL,
  status text NOT NULL,
  current_step text NOT NULL,
  counters jsonb NOT NULL DEFAULT '{}',
  created_by text REFERENCES dossier.app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dossier.batch_file (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  batch_id text NOT NULL REFERENCES dossier.ingestion_batch(id) ON DELETE CASCADE,
  source_object_id text REFERENCES dossier.source_object(id),
  original_name text NOT NULL,
  status text NOT NULL,
  duplicate_of_document_id text,
  warnings jsonb NOT NULL DEFAULT '[]',
  extracted_text text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dossier.document (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  collection_id text NOT NULL REFERENCES dossier.collection(id),
  display_name text NOT NULL,
  document_type text NOT NULL,
  classification text NOT NULL,
  status text NOT NULL,
  owner_id text REFERENCES dossier.app_user(id),
  current_version_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dossier.document_version (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  document_id text NOT NULL REFERENCES dossier.document(id) ON DELETE CASCADE,
  source_object_id text REFERENCES dossier.source_object(id),
  version_number integer NOT NULL CHECK (version_number > 0),
  language text,
  page_count integer NOT NULL DEFAULT 0 CHECK (page_count >= 0),
  quality numeric(5,4) CHECK (quality BETWEEN 0 AND 1),
  extracted_text text NOT NULL DEFAULT '',
  warnings jsonb NOT NULL DEFAULT '[]',
  stamps jsonb NOT NULL DEFAULT '[]',
  transcript jsonb NOT NULL DEFAULT '[]',
  provenance jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version_number)
);

ALTER TABLE dossier.document
  DROP CONSTRAINT IF EXISTS document_current_version_fk;
ALTER TABLE dossier.document
  ADD CONSTRAINT document_current_version_fk
  FOREIGN KEY (current_version_id) REFERENCES dossier.document_version(id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE dossier.batch_file
  DROP CONSTRAINT IF EXISTS batch_file_duplicate_document_fk;
ALTER TABLE dossier.batch_file
  ADD CONSTRAINT batch_file_duplicate_document_fk
  FOREIGN KEY (duplicate_of_document_id) REFERENCES dossier.document(id);

CREATE TABLE IF NOT EXISTS dossier.query_run (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  user_id text REFERENCES dossier.app_user(id),
  question text NOT NULL,
  mode text NOT NULL,
  status text NOT NULL,
  answer_markdown text NOT NULL,
  claims jsonb NOT NULL DEFAULT '[]',
  citations jsonb NOT NULL DEFAULT '[]',
  missing_information jsonb NOT NULL DEFAULT '[]',
  conflicts jsonb NOT NULL DEFAULT '[]',
  quality jsonb NOT NULL DEFAULT '{}',
  execution jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dossier.generation_project (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  created_by text REFERENCES dossier.app_user(id),
  title text NOT NULL,
  status text NOT NULL,
  objective text NOT NULL DEFAULT '',
  audience text NOT NULL DEFAULT '',
  language text NOT NULL,
  corpus jsonb NOT NULL DEFAULT '[]',
  sections jsonb NOT NULL DEFAULT '[]',
  coverage jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dossier.ai_runtime (
  tenant_id text PRIMARY KEY REFERENCES dossier.tenant(id),
  mode text NOT NULL CHECK (mode IN ('offline_strict', 'local_preferred', 'external_allowed')),
  network_egress text NOT NULL,
  require_job_confirmation boolean NOT NULL DEFAULT false,
  telemetry_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dossier.ai_provider (
  id text NOT NULL,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('local', 'cloud')),
  enabled boolean NOT NULL DEFAULT false,
  configured boolean NOT NULL DEFAULT false,
  status text NOT NULL,
  endpoint text NOT NULL,
  default_model text NOT NULL DEFAULT '',
  capabilities text[] NOT NULL DEFAULT '{}',
  secret_ref text,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS dossier.policy_release (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  name text NOT NULL,
  status text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  policy jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name, revision)
);

CREATE TABLE IF NOT EXISTS dossier.audit_event (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  action text NOT NULL,
  subject jsonb NOT NULL,
  actor text NOT NULL,
  occurred_at timestamptz NOT NULL,
  trace_id text NOT NULL,
  before_state jsonb,
  after_state jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS dossier.audit_package (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  status text NOT NULL,
  scope jsonb NOT NULL,
  include_content boolean NOT NULL DEFAULT false,
  manifest jsonb NOT NULL,
  signature jsonb NOT NULL,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dossier.idempotency_key (
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  operation text NOT NULL,
  key_hash text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  response_status integer,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, operation, key_hash)
);

CREATE INDEX IF NOT EXISTS document_collection_status_idx
  ON dossier.document (tenant_id, collection_id, status);
CREATE INDEX IF NOT EXISTS document_version_source_idx
  ON dossier.document_version (tenant_id, source_object_id);
CREATE INDEX IF NOT EXISTS ingestion_batch_recent_idx
  ON dossier.ingestion_batch (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS query_run_recent_idx
  ON dossier.query_run (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_event_recent_idx
  ON dossier.audit_event (tenant_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_event_trace_idx
  ON dossier.audit_event (tenant_id, trace_id);
CREATE INDEX IF NOT EXISTS idempotency_expiry_idx
  ON dossier.idempotency_key (expires_at);

INSERT INTO dossier.schema_migration (version, name)
VALUES (1, 'initial_postgresql')
ON CONFLICT (version) DO NOTHING;

COMMIT;
