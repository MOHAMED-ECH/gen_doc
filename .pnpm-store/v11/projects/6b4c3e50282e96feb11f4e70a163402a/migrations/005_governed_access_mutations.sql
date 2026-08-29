BEGIN;

ALTER TABLE dossier.app_user
  ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS dossier.content_export_approval_request (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  collection_grant_id text NOT NULL REFERENCES dossier.collection_grant(id) ON DELETE CASCADE,
  grant_revision integer NOT NULL CHECK (grant_revision > 0),
  status text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by text NOT NULL REFERENCES dossier.app_user(id),
  request_justification text NOT NULL CHECK (length(request_justification) >= 12),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by text REFERENCES dossier.app_user(id),
  decision_justification text,
  decided_at timestamptz,
  CHECK (status = 'cancelled' OR decided_by IS NULL OR decided_by <> requested_by),
  CHECK (
    (status = 'pending' AND decided_by IS NULL AND decided_at IS NULL)
    OR
    (status <> 'pending' AND decided_by IS NOT NULL AND decided_at IS NOT NULL AND length(decision_justification) >= 12)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS content_export_one_pending_idx
  ON dossier.content_export_approval_request (collection_grant_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS content_export_approval_queue_idx
  ON dossier.content_export_approval_request (tenant_id, status, requested_at DESC);

CREATE TABLE IF NOT EXISTS dossier.privileged_role_approval_request (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  user_id text NOT NULL REFERENCES dossier.app_user(id) ON DELETE CASCADE,
  identity_revision integer NOT NULL CHECK (identity_revision > 0),
  role_ids text[] NOT NULL CHECK (cardinality(role_ids) > 0),
  status text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by text NOT NULL REFERENCES dossier.app_user(id),
  request_justification text NOT NULL CHECK (length(request_justification) >= 12),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by text REFERENCES dossier.app_user(id),
  decision_justification text,
  decided_at timestamptz,
  CHECK (status = 'cancelled' OR decided_by IS NULL OR decided_by <> requested_by),
  CHECK (
    (status = 'pending' AND decided_by IS NULL AND decided_at IS NULL)
    OR
    (status <> 'pending' AND decided_by IS NOT NULL AND decided_at IS NOT NULL AND length(decision_justification) >= 12)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS privileged_role_one_pending_idx
  ON dossier.privileged_role_approval_request (user_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS privileged_role_approval_queue_idx
  ON dossier.privileged_role_approval_request (tenant_id, status, requested_at DESC);

COMMIT;
