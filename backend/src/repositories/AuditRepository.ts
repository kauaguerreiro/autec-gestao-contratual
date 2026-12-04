import type BetterSqlite3 from 'better-sqlite3';

export class AuditRepository {
  constructor(private readonly db: BetterSqlite3.Database) {}

  log(orgId: number | null, userId: number | null, action: string, detail?: unknown, ip?: string | null): void {
    this.db
      .prepare('INSERT INTO audit_log (org_id, user_id, action, detail, ip) VALUES (?, ?, ?, ?, ?)')
      .run(orgId, userId, action, detail === undefined ? null : JSON.stringify(detail), ip ?? null);
  }

  recent(orgId: number, limit = 100) {
    return this.db
      .prepare(
        `SELECT a.id, a.action, a.detail, a.at, a.ip, u.name AS user
         FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
         WHERE a.org_id = ? ORDER BY a.id DESC LIMIT ?`,
      )
      .all(orgId, limit);
  }

  byUser(userId: number, limit = 500) {
    return this.db.prepare('SELECT action, detail, at, ip FROM audit_log WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit);
  }

  /** Apaga registros mais antigos que o prazo de retenção. */
  purgeOlderThan(days: number): number {
    return this.db.prepare("DELETE FROM audit_log WHERE at < datetime('now', ?)").run(`-${Math.max(1, Math.round(days))} days`).changes;
  }
}
