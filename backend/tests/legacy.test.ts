/** Migração da versão 1.x: dados antigos vão para o espaço pessoal do admin, criptografados. */
import assert from 'node:assert/strict';
import BetterSqlite3 from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, it } from 'node:test';
import { buildContainer } from '../src/container.js';
import { Database } from '../src/database/Database.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'autec-legacy-'));
after(() => { Database.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

it('migra a base 1.x para espaços criptografados', () => {
  const dbFile = path.join(tmp, 'old.db');
  const filesDir = path.join(tmp, 'files');
  fs.mkdirSync(path.join(filesDir, '1'), { recursive: true });
  const legacyFile = path.join(filesDir, '1', 'd1');
  fs.writeFileSync(legacyFile, '%PDF-1.4 texto-antigo-em-aberto');
  const mig = path.join(import.meta.dirname, '../src/database/migrations');
  const db = new BetterSqlite3(dbFile);
  db.exec(`CREATE TABLE _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (const f of ['001_init.sql', '002_oauth.sql']) { db.exec(fs.readFileSync(path.join(mig, f), 'utf8')); db.prepare('INSERT INTO _migrations (name) VALUES (?)').run(f); }
  db.prepare("INSERT INTO organizations (name) VALUES ('Autec')").run();
  db.prepare("INSERT INTO users (org_id, name, email, password_hash, role, initials) VALUES (1, 'Admin Antigo', 'adm@renapsi.org.br', 'x', 'admin', 'AA')").run();
  db.prepare("INSERT INTO folders (org_id, id, parent_id, name, position) VALUES (1, 'u1', NULL, 'Unidade Antiga', 0)").run();
  db.prepare("INSERT INTO documents (org_id, id, folder_id, name, data) VALUES (1, 'd1', 'u1', 'Contrato Antigo', ?)").run(JSON.stringify({ id: 'd1', name: 'Contrato Antigo' }));
  db.prepare("INSERT INTO alerts (org_id, folder_id, days) VALUES (1, 'u1', 45)").run();
  db.prepare("INSERT INTO files (org_id, document_id, mime, size, original_name, storage_path) VALUES (1, 'd1', 'application/pdf', 10, 'a.pdf', ?)").run(legacyFile);
  db.close();

  const c = buildContainer({ databaseFile: dbFile, storageDir: filesDir, encryptionKey: 'chave-de-teste-com-mais-de-32-caracteres!!' });
  const user = { id: 1, orgId: 1, role: 'admin' as const, email: 'adm@renapsi.org.br' };
  const [space] = c.services.spaces.list(user);
  assert.equal(space!.kind, 'personal');
  assert.equal(space!.data.folders[0]!.name, 'Unidade Antiga');
  assert.equal(space!.data.files.u1![0]!.name, 'Contrato Antigo');
  assert.equal(space!.data.alerts.u1, 45);
  assert.ok(!fs.existsSync(legacyFile), 'o arquivo antigo em texto aberto foi apagado');
  assert.ok(c.services.spaces.readFile(user, 'd1').body.toString().includes('texto-antigo-em-aberto'));
  const raw = fs.readFileSync(dbFile).toString('latin1');
  assert.ok(!c.database.db.prepare("SELECT 1 FROM sqlite_master WHERE name='documents'").get(), 'tabelas antigas removidas');
  assert.ok(raw.length > 0);
});
