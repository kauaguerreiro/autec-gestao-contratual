import type BetterSqlite3 from 'better-sqlite3';
import type { Role, User, UserWithHash } from '../models/index.js';

const map = (r: any): UserWithHash => ({
  id: r.id,
  orgId: r.org_id,
  name: r.name,
  email: r.email,
  role: r.role,
  initials: r.initials,
  active: !!r.active,
  pending: !!r.pending,
  createdAt: r.created_at,
  lastLoginAt: r.last_login_at,
  passwordHash: r.password_hash,
  tokenVersion: r.token_version ?? 0,
});

export class UserRepository {
  constructor(private readonly db: BetterSqlite3.Database) {}

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as any).n;
  }

  findByEmail(email: string): UserWithHash | undefined {
    const r = this.db.prepare('SELECT * FROM users WHERE email = ?').get(email.toLowerCase());
    return r ? map(r) : undefined;
  }

  findById(id: number): UserWithHash | undefined {
    const r = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    return r ? map(r) : undefined;
  }

  listByOrg(orgId: number): User[] {
    return this.db.prepare('SELECT * FROM users WHERE org_id = ? ORDER BY pending DESC, name').all(orgId).map((r) => strip(map(r)));
  }

  /** Busca de colegas para compartilhar (só contas ativas e aprovadas, só nome e e-mail). */
  directory(orgId: number, q: string, limit = 8): Array<{ id: number; name: string; email: string }> {
    const like = `%${q.replace(/[%_\\]/g, (c) => '\\' + c)}%`;
    return this.db
      .prepare(
        `SELECT id, name, email FROM users WHERE org_id = ? AND active = 1 AND pending = 0
         AND (email LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\') ORDER BY name LIMIT ?`,
      )
      .all(orgId, like, like, limit) as any;
  }

  firstAdmin(orgId: number): UserWithHash | undefined {
    const r = this.db.prepare("SELECT * FROM users WHERE org_id = ? AND role = 'admin' ORDER BY id LIMIT 1").get(orgId);
    return r ? map(r) : undefined;
  }

  create(data: {
    orgId: number; name: string; email: string; passwordHash: string; role: Role; initials: string;
    provider?: string; pending?: boolean; termsVersion?: string | null;
  }): UserWithHash {
    const id = this.db
      .prepare(
        `INSERT INTO users (org_id, name, email, password_hash, role, initials, auth_provider, pending, terms_version, terms_accepted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? IS NULL THEN NULL ELSE datetime('now') END)`,
      )
      .run(
        data.orgId, data.name, data.email.toLowerCase(), data.passwordHash, data.role, data.initials,
        data.provider ?? 'password', data.pending ? 1 : 0, data.termsVersion ?? null, data.termsVersion ?? null,
      ).lastInsertRowid;
    return this.findById(Number(id))!;
  }

  updatePassword(id: number, passwordHash: string): void {
    this.db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?').run(passwordHash, id);
  }

  update(id: number, data: Partial<{ role: Role; active: boolean; name: string }>): void {
    if (data.role) this.db.prepare('UPDATE users SET role = ?, token_version = token_version + 1 WHERE id = ?').run(data.role, id);
    if (data.active !== undefined) this.db.prepare('UPDATE users SET active = ?, token_version = token_version + 1 WHERE id = ?').run(data.active ? 1 : 0, id);
    if (data.name) this.db.prepare('UPDATE users SET name = ? WHERE id = ?').run(data.name, id);
  }

  approve(id: number): void {
    this.db.prepare('UPDATE users SET pending = 0, active = 1 WHERE id = ?').run(id);
  }

  /** Encerra todas as sessões abertas da conta. */
  revokeSessions(id: number): void {
    this.db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?').run(id);
  }

  acceptTerms(id: number, version: string): void {
    this.db.prepare("UPDATE users SET terms_version = ?, terms_accepted_at = datetime('now') WHERE id = ?").run(version, id);
  }

  termsOf(id: number): { version: string | null; acceptedAt: string | null } {
    const r = this.db.prepare('SELECT terms_version, terms_accepted_at FROM users WHERE id = ?').get(id) as any;
    return { version: r?.terms_version ?? null, acceptedAt: r?.terms_accepted_at ?? null };
  }

  touchLogin(id: number): void {
    this.db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(id);
  }
}

/** Remove dados internos (hash da senha, versão da sessão) antes de devolver o usuário. */
export type UserWithHashRow = UserWithHash;

export function strip(u: UserWithHash): User {
  const { passwordHash: _h, tokenVersion: _t, ...rest } = u;
  return rest;
}
