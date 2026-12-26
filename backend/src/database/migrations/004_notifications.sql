-- Avisos de vencimento: preferências por pessoa (e-mail, Teams/Slack e agenda assinável).
-- O endereço do webhook e o token da agenda são guardados criptografados; a busca da agenda usa só o hash do token.
CREATE TABLE IF NOT EXISTS notification_prefs (
  user_id        INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email          INTEGER NOT NULL DEFAULT 0,
  frequency      TEXT    NOT NULL DEFAULT 'weekly' CHECK (frequency IN ('daily','weekly')),
  days           INTEGER NOT NULL DEFAULT 30,
  webhook_enc    TEXT,
  calendar_hash  TEXT UNIQUE,
  calendar_enc   TEXT,
  last_digest    TEXT,
  updated_at     TEXT
);
