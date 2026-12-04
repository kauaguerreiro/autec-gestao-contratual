import type BetterSqlite3 from 'better-sqlite3';
import type { Space, SpaceKind, SpaceRole } from '../models/index.js';

export interface SpaceRow extends Space { nameEnc: string | null; dataEnc: Buffer | null }
export interface MembershipRow extends SpaceRow { role: SpaceRole }
export interface MemberRow { userId: number; name: string; email: string; role: SpaceRole; active: boolean; addedAt: string }

const map = (r: any): SpaceRow => ({
  id: r.id, orgId: r.org_id, kind: r.kind, ownerId: r.owner_id, rev: r.rev, nameEnc: r.name_enc, dataEnc: r.data_enc ?? null,
});

/** Espaços, membros e o índice documento → espaço. */
export class SpaceRepository {
  constructor(private readonly db: BetterSqlite3.Database) {}

  transaction<T>(fn: () => T): T { return this.db.transaction(fn)(); }

  create(orgId: number, kind: SpaceKind, ownerId: number, nameEnc: string | null): number {
    const id = Number(
      this.db.prepare('INSERT INTO spaces (org_id, kind, owner_id, name_enc) VALUES (?, ?, ?, ?)').run(orgId, kind, ownerId, nameEnc).lastInsertRowid,
    );
    this.setMember(id, ownerId, 'owner', ownerId);
    return id;
  }

  find(id: number): SpaceRow | undefined {
    const r = this.db.prepare('SELECT * FROM spaces WHERE id = ?').get(id);
    return r ? map(r) : undefined;
  }

  personalOf(userId: number): SpaceRow | undefined {
    const r = this.db.prepare("SELECT * FROM spaces WHERE owner_id = ? AND kind = 'personal'").get(userId);
    return r ? map(r) : undefined;
  }

  /** Espaços que a pessoa pode acessar, com o papel dela em cada um. */
  forUser(userId: number): MembershipRow[] {
    return (this.db
      .prepare('SELECT s.*, m.role FROM spaces s JOIN space_members m ON m.space_id = s.id WHERE m.user_id = ? ORDER BY s.kind DESC, s.id')
      .all(userId) as any[]).map((r) => ({ ...map(r), role: r.role }));
  }

  ownedBy(userId: number): SpaceRow[] {
    return (this.db.prepare('SELECT * FROM spaces WHERE owner_id = ?').all(userId) as any[]).map(map);
  }

  /** Grava o conteúdo só se ninguém salvou antes (controle otimista por "rev"). */
  saveData(id: number, expectedRev: number, dataEnc: Buffer): number | null {
    const r = this.db
      .prepare("UPDATE spaces SET data_enc = ?, rev = rev + 1, updated_at = datetime('now') WHERE id = ? AND rev = ?")
      .run(dataEnc, id, expectedRev);
    return r.changes ? expectedRev + 1 : null;
  }

  setName(id: number, nameEnc: string | null): void {
    this.db.prepare('UPDATE spaces SET name_enc = ? WHERE id = ?').run(nameEnc, id);
  }

  convertToShared(id: number, newOwnerId: number, nameEnc: string | null): void {
    this.db.prepare("UPDATE spaces SET kind = 'shared', owner_id = ?, name_enc = ? WHERE id = ?").run(newOwnerId, nameEnc, id);
  }

  setOwner(id: number, ownerId: number): void {
    this.db.prepare('UPDATE spaces SET owner_id = ? WHERE id = ?').run(ownerId, id);
  }

  delete(id: number): void {
    this.db.prepare('DELETE FROM space_documents WHERE space_id = ?').run(id);
    this.db.prepare('DELETE FROM space_members WHERE space_id = ?').run(id);
    this.db.prepare('DELETE FROM spaces WHERE id = ?').run(id);
  }

  // ── membros ──
  roleOf(spaceId: number, userId: number): SpaceRole | null {
    const r = this.db.prepare('SELECT role FROM space_members WHERE space_id = ? AND user_id = ?').get(spaceId, userId) as any;
    return r?.role ?? null;
  }

  members(spaceId: number): MemberRow[] {
    return (this.db
      .prepare(
        `SELECT m.user_id, m.role, m.added_at, u.name, u.email, u.active FROM space_members m JOIN users u ON u.id = m.user_id
         WHERE m.space_id = ? ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, u.name`,
      )
      .all(spaceId) as any[]).map((r) => ({ userId: r.user_id, name: r.name, email: r.email, role: r.role, active: !!r.active, addedAt: r.added_at }));
  }

  setMember(spaceId: number, userId: number, role: SpaceRole, addedBy: number): void {
    this.db
      .prepare(
        `INSERT INTO space_members (space_id, user_id, role, added_by) VALUES (?, ?, ?, ?)
         ON CONFLICT(space_id, user_id) DO UPDATE SET role = excluded.role`,
      )
      .run(spaceId, userId, role, addedBy);
  }

  removeMember(spaceId: number, userId: number): void {
    this.db.prepare('DELETE FROM space_members WHERE space_id = ? AND user_id = ?').run(spaceId, userId);
  }

  // ── índice documento → espaço ──
  spaceOfDocument(documentId: string): number | null {
    const r = this.db.prepare('SELECT space_id FROM space_documents WHERE document_id = ?').get(documentId) as any;
    return r?.space_id ?? null;
  }

  claimDocuments(spaceId: number, ids: string[]): void {
    const st = this.db.prepare('INSERT INTO space_documents (document_id, space_id) VALUES (?, ?) ON CONFLICT(document_id) DO UPDATE SET space_id = excluded.space_id');
    for (const id of ids) st.run(id, spaceId);
  }

  releaseDocuments(ids: string[]): void {
    const st = this.db.prepare('DELETE FROM space_documents WHERE document_id = ?');
    for (const id of ids) st.run(id);
  }
}
