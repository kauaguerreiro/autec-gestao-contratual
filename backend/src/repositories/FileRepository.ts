import type BetterSqlite3 from 'better-sqlite3';
import type { StoredFile } from '../models/index.js';

const map = (r: any): StoredFile => ({
  documentId: r.document_id, spaceId: r.space_id, mime: r.mime, size: r.size,
  nameEnc: r.name_enc, storageKey: r.storage_key, uploadedAt: r.uploaded_at,
});

export class FileRepository {
  constructor(private readonly db: BetterSqlite3.Database) {}

  find(documentId: string): StoredFile | undefined {
    const r = this.db.prepare('SELECT * FROM stored_files WHERE document_id = ?').get(documentId);
    return r ? map(r) : undefined;
  }

  inSpace(spaceId: number): StoredFile[] {
    return (this.db.prepare('SELECT * FROM stored_files WHERE space_id = ?').all(spaceId) as any[]).map(map);
  }

  upsert(f: Omit<StoredFile, 'uploadedAt'> & { uploadedBy: number }): void {
    this.db
      .prepare(
        `INSERT INTO stored_files (document_id, space_id, mime, size, name_enc, storage_key, uploaded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(document_id) DO UPDATE SET space_id=excluded.space_id, mime=excluded.mime, size=excluded.size,
           name_enc=excluded.name_enc, storage_key=excluded.storage_key, uploaded_by=excluded.uploaded_by, uploaded_at=datetime('now')`,
      )
      .run(f.documentId, f.spaceId, f.mime, f.size, f.nameEnc, f.storageKey, f.uploadedBy);
  }

  moveTo(spaceId: number, ids: string[]): void {
    const st = this.db.prepare('UPDATE stored_files SET space_id = ? WHERE document_id = ?');
    for (const id of ids) st.run(spaceId, id);
  }

  delete(documentId: string): void {
    this.db.prepare('DELETE FROM stored_files WHERE document_id = ?').run(documentId);
  }
}
