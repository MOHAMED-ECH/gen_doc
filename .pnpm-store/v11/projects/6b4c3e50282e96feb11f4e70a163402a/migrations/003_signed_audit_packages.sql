BEGIN;

ALTER TABLE dossier.audit_package
  ADD COLUMN IF NOT EXISTS requested_by text,
  ADD COLUMN IF NOT EXISTS purpose text,
  ADD COLUMN IF NOT EXISTS artifact jsonb,
  ADD COLUMN IF NOT EXISTS verification jsonb,
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
  ADD COLUMN IF NOT EXISTS revocation_justification text;

CREATE INDEX IF NOT EXISTS audit_package_lifecycle_idx
  ON dossier.audit_package (tenant_id, status, expires_at DESC);

COMMIT;
