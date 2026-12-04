-- Autec 2.0: dados privados por usuário, compartilhamento com permissão e criptografia em repouso.

-- Contas: aprovação, revogação de sessões e registro do aceite dos termos (LGPD)
ALTER TABLE users ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN terms_version TEXT;
ALTER TABLE users ADD COLUMN terms_accepted_at TEXT;

-- Espaços: "personal" (só do dono) ou "shared" (pasta compartilhada com membros).
-- name_enc e data_enc são criptografados (AES-256-GCM); o banco não guarda contratos em texto aberto.
CREATE TABLE IF NOT EXISTS spaces (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id     INTEGER NOT NULL REFERENCES organizations(id),
  kind       TEXT    NOT NULL CHECK (kind IN ('personal','shared')),
  owner_id   INTEGER NOT NULL REFERENCES users(id),
  name_enc   TEXT,
  rev        INTEGER NOT NULL DEFAULT 0,
  data_enc   BLOB,
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_spaces_personal ON spaces(owner_id) WHERE kind = 'personal';

-- Quem pode acessar cada espaço e com qual papel
CREATE TABLE IF NOT EXISTS space_members (
  space_id INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id  INTEGER NOT NULL REFERENCES users(id),
  role     TEXT    NOT NULL CHECK (role IN ('owner','editor','viewer')),
  added_by INTEGER REFERENCES users(id),
  added_at TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (space_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_members_user ON space_members(user_id);

-- A que espaço pertence cada documento (base da checagem de permissão dos arquivos)
CREATE TABLE IF NOT EXISTS space_documents (
  document_id TEXT    PRIMARY KEY,
  space_id    INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_spacedocs_space ON space_documents(space_id);

-- Arquivos originais, criptografados em disco com nome aleatório
CREATE TABLE IF NOT EXISTS stored_files (
  document_id TEXT    PRIMARY KEY,
  space_id    INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  mime        TEXT    NOT NULL,
  size        INTEGER NOT NULL,
  name_enc    TEXT,
  storage_key TEXT    NOT NULL,
  uploaded_by INTEGER REFERENCES users(id),
  uploaded_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

ALTER TABLE audit_log ADD COLUMN ip TEXT;
