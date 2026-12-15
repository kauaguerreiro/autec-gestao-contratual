import type BetterSqlite3 from 'better-sqlite3';

export class OrganizationRepository {
  constructor(private readonly db: BetterSqlite3.Database) {}

  first(): { id: number; name: string } | undefined {
    return this.db.prepare('SELECT id, name FROM organizations ORDER BY id LIMIT 1').get() as any;
  }

  create(name: string): number {
    return Number(this.db.prepare('INSERT INTO organizations (name) VALUES (?)').run(name).lastInsertRowid);
  }
}
