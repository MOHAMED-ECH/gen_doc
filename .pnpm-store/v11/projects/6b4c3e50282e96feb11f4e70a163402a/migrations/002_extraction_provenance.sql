BEGIN;

CREATE TABLE IF NOT EXISTS dossier.extraction_run (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  document_version_id text NOT NULL REFERENCES dossier.document_version(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('succeeded', 'partial', 'needs_ocr', 'unsupported', 'failed')),
  format text NOT NULL,
  language text NOT NULL DEFAULT 'und',
  page_count integer NOT NULL DEFAULT 0 CHECK (page_count >= 0),
  engine_name text NOT NULL,
  engine_version text NOT NULL,
  engine_backend text NOT NULL,
  offline boolean NOT NULL DEFAULT true,
  quality jsonb NOT NULL DEFAULT '{}',
  statistics jsonb NOT NULL DEFAULT '{}',
  warnings jsonb NOT NULL DEFAULT '[]',
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (document_version_id, id)
);

CREATE TABLE IF NOT EXISTS dossier.content_segment (
  document_version_id text NOT NULL REFERENCES dossier.document_version(id) ON DELETE CASCADE,
  segment_id text NOT NULL,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  extraction_run_id text NOT NULL REFERENCES dossier.extraction_run(id) ON DELETE CASCADE,
  segment_index integer NOT NULL CHECK (segment_index >= 0),
  kind text NOT NULL DEFAULT 'text',
  text_content text NOT NULL,
  page_number integer CHECK (page_number > 0),
  locator jsonb NOT NULL DEFAULT '{}',
  bbox_x0 numeric(9,6) CHECK (bbox_x0 BETWEEN 0 AND 1),
  bbox_y0 numeric(9,6) CHECK (bbox_y0 BETWEEN 0 AND 1),
  bbox_x1 numeric(9,6) CHECK (bbox_x1 BETWEEN 0 AND 1),
  bbox_y1 numeric(9,6) CHECK (bbox_y1 BETWEEN 0 AND 1),
  extraction_method text NOT NULL,
  confidence numeric(5,4) CHECK (confidence BETWEEN 0 AND 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_version_id, segment_id),
  CHECK (
    (bbox_x0 IS NULL AND bbox_y0 IS NULL AND bbox_x1 IS NULL AND bbox_y1 IS NULL)
    OR (bbox_x0 < bbox_x1 AND bbox_y0 < bbox_y1)
  )
);

CREATE TABLE IF NOT EXISTS dossier.document_figure (
  document_version_id text NOT NULL REFERENCES dossier.document_version(id) ON DELETE CASCADE,
  figure_id text NOT NULL,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  extraction_run_id text NOT NULL REFERENCES dossier.extraction_run(id) ON DELETE CASCADE,
  kind text NOT NULL,
  page_number integer CHECK (page_number > 0),
  locator jsonb NOT NULL DEFAULT '{}',
  bbox_x0 numeric(9,6) CHECK (bbox_x0 BETWEEN 0 AND 1),
  bbox_y0 numeric(9,6) CHECK (bbox_y0 BETWEEN 0 AND 1),
  bbox_x1 numeric(9,6) CHECK (bbox_x1 BETWEEN 0 AND 1),
  bbox_y1 numeric(9,6) CHECK (bbox_y1 BETWEEN 0 AND 1),
  caption text,
  object_key text,
  source_hash text,
  review_status text NOT NULL DEFAULT 'detected',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_version_id, figure_id),
  CHECK (
    (bbox_x0 IS NULL AND bbox_y0 IS NULL AND bbox_x1 IS NULL AND bbox_y1 IS NULL)
    OR (bbox_x0 < bbox_x1 AND bbox_y0 < bbox_y1)
  )
);

CREATE TABLE IF NOT EXISTS dossier.stamp_detection (
  document_version_id text NOT NULL REFERENCES dossier.document_version(id) ON DELETE CASCADE,
  stamp_id text NOT NULL,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  extraction_run_id text NOT NULL REFERENCES dossier.extraction_run(id) ON DELETE CASCADE,
  page_number integer CHECK (page_number > 0),
  text_content text NOT NULL DEFAULT '',
  locator jsonb NOT NULL DEFAULT '{}',
  bbox_x0 numeric(9,6) CHECK (bbox_x0 BETWEEN 0 AND 1),
  bbox_y0 numeric(9,6) CHECK (bbox_y0 BETWEEN 0 AND 1),
  bbox_x1 numeric(9,6) CHECK (bbox_x1 BETWEEN 0 AND 1),
  bbox_y1 numeric(9,6) CHECK (bbox_y1 BETWEEN 0 AND 1),
  detection_method text NOT NULL,
  confidence numeric(5,4) CHECK (confidence BETWEEN 0 AND 1),
  review_status text NOT NULL CHECK (review_status IN ('detected', 'needs_review', 'confirmed', 'rejected')),
  reviewed_by text REFERENCES dossier.app_user(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_version_id, stamp_id),
  CHECK (
    (bbox_x0 IS NULL AND bbox_y0 IS NULL AND bbox_x1 IS NULL AND bbox_y1 IS NULL)
    OR (bbox_x0 < bbox_x1 AND bbox_y0 < bbox_y1)
  )
);

CREATE INDEX IF NOT EXISTS extraction_run_version_idx
  ON dossier.extraction_run (tenant_id, document_version_id, completed_at DESC);
CREATE INDEX IF NOT EXISTS content_segment_page_idx
  ON dossier.content_segment (tenant_id, document_version_id, page_number, segment_index);
CREATE INDEX IF NOT EXISTS content_segment_locator_idx
  ON dossier.content_segment USING gin (locator);
CREATE INDEX IF NOT EXISTS document_figure_page_idx
  ON dossier.document_figure (tenant_id, document_version_id, page_number);
CREATE INDEX IF NOT EXISTS stamp_detection_review_idx
  ON dossier.stamp_detection (tenant_id, review_status, created_at DESC);

INSERT INTO dossier.schema_migration (version, name)
VALUES (2, 'extraction_provenance')
ON CONFLICT (version) DO NOTHING;

COMMIT;
