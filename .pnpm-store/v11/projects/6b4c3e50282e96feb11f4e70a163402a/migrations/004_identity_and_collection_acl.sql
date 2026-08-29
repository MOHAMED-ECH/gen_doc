BEGIN;

ALTER TABLE dossier.app_user
  ADD COLUMN IF NOT EXISTS display_name text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS identity_provider text,
  ADD COLUMN IF NOT EXISTS idp_subject text;

CREATE UNIQUE INDEX IF NOT EXISTS app_user_idp_subject_idx
  ON dossier.app_user (tenant_id, identity_provider, idp_subject)
  WHERE idp_subject IS NOT NULL;

CREATE TABLE IF NOT EXISTS dossier.app_role (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  name text NOT NULL,
  label text NOT NULL,
  system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE IF NOT EXISTS dossier.role_permission (
  role_id text NOT NULL REFERENCES dossier.app_role(id) ON DELETE CASCADE,
  permission text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (role_id, permission)
);

CREATE TABLE IF NOT EXISTS dossier.user_role (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  user_id text NOT NULL REFERENCES dossier.app_user(id) ON DELETE CASCADE,
  role_id text NOT NULL REFERENCES dossier.app_role(id) ON DELETE CASCADE,
  assigned_by text REFERENCES dossier.app_user(id),
  justification text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, role_id)
);

CREATE TABLE IF NOT EXISTS dossier.collection_grant (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES dossier.tenant(id),
  user_id text NOT NULL REFERENCES dossier.app_user(id) ON DELETE CASCADE,
  collection_id text NOT NULL REFERENCES dossier.collection(id) ON DELETE CASCADE,
  access_level text NOT NULL CHECK (access_level IN ('viewer', 'contributor', 'manager')),
  permissions text[] NOT NULL DEFAULT '{}',
  content_export boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  granted_by text REFERENCES dossier.app_user(id),
  justification text,
  granted_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, collection_id)
);

CREATE INDEX IF NOT EXISTS collection_grant_acl_idx
  ON dossier.collection_grant (tenant_id, collection_id, user_id)
  WHERE status = 'active';

COMMIT;
