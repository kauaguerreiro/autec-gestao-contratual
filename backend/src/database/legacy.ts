import type BetterSqlite3 from 'better-sqlite3';
import type { ContractDocument, FolderNode, SpaceData } from '../models/index.js';
import type { SpaceRepository } from '../repositories/SpaceRepository.js';
import type { UserRepository } from '../repositories/UserRepository.js';
import type { FileStorageService } from '../services/FileStorageService.js';
import type { SpaceService } from '../services/SpaceService.js';

const exists = (db: BetterSqlite3.Database, t: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);

/**
 * Migração da versão 1.x (um espaço único por organização, sem criptografia) para a 2.0.
 * Os dados antigos vão para o espaço PESSOAL do primeiro administrador — ninguém mais passa a vê-los
 * até que ele compartilhe. Os arquivos são criptografados e os originais em texto aberto são apagados.
 */
export function migrateLegacy(
  db: BetterSqlite3.Database, deps: { spaces: SpaceRepository; users: UserRepository; files: FileStorageService; spaceService: SpaceService },
): void {
  if (!exists(db, 'documents')) return;
  const orgs = db.prepare('SELECT DISTINCT org_id FROM (SELECT org_id FROM documents UNION SELECT org_id FROM folders)').all() as any[];
  for (const { org_id: orgId } of orgs) {
    const admin = deps.users.firstAdmin(orgId);
    if (!admin) continue;
    const spaceId = deps.spaceService.ensurePersonal(admin);
    const rows = db.prepare('SELECT id, parent_id, name, icon, created_at FROM folders WHERE org_id = ? ORDER BY position').all(orgId) as any[];
    const byId = new Map<string, FolderNode>();
    rows.forEach((r) => byId.set(r.id, { id: r.id, name: r.name, ...(r.icon ? { icon: r.icon } : {}), ...(r.created_at ? { createdAt: r.created_at } : {}), children: [] }));
    const folders: FolderNode[] = [];
    rows.forEach((r) => (r.parent_id && byId.get(r.parent_id) ? byId.get(r.parent_id)!.children : folders).push(byId.get(r.id)!));
    const files: Record<string, ContractDocument[]> = { root: [] };
    for (const d of db.prepare('SELECT folder_id, data FROM documents WHERE org_id = ?').all(orgId) as any[]) {
      (files[d.folder_id ?? 'root'] ??= []).push(JSON.parse(d.data));
    }
    const alerts: Record<string, number> = {};
    for (const a of db.prepare('SELECT folder_id, days FROM alerts WHERE org_id = ?').all(orgId) as any[]) alerts[a.folder_id] = a.days;
    const data: SpaceData = { folders, files, alerts };
    const space = deps.spaces.find(spaceId)!;
    deps.spaces.saveData(spaceId, space.rev, deps.spaceService.encode(spaceId, data));
    const ids = Object.values(files).flat().map((d) => String(d.id));
    deps.spaces.claimDocuments(spaceId, ids);
    if (exists(db, 'files')) {
      for (const f of db.prepare('SELECT * FROM files WHERE org_id = ?').all(orgId) as any[]) {
        deps.files.importLegacy(spaceId, admin.id, f.document_id, f.storage_path, f.mime, f.original_name);
      }
    }
    console.log(`  Migração: ${ids.length} documento(s) da organização ${orgId} movidos para o espaço pessoal de ${admin.email}, agora criptografados.`);
  }
  db.exec('DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS documents; DROP TABLE IF EXISTS folders; DROP TABLE IF EXISTS alerts;');
}
