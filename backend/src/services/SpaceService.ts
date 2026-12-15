import type { AuthUser, ContractDocument, FolderNode, SpaceData, SpaceRole } from '../models/index.js';
import { SpaceRepository, type SpaceRow } from '../repositories/SpaceRepository.js';
import { UserRepository, strip } from '../repositories/UserRepository.js';
import type { DataCipher } from '../utils/crypto.js';
import { HttpError } from '../utils/HttpError.js';
import { detachFolder, documentIds, folderIds, moneyToCents } from '../utils/tree.js';
import { AuditService } from './AuditService.js';
import { FileStorageService } from './FileStorageService.js';

type Need = 'read' | 'edit' | 'owner';
const RANK: Record<SpaceRole, number> = { viewer: 1, editor: 2, owner: 3 };
const NEED: Record<Need, number> = { read: 1, edit: 2, owner: 3 };
const EMPTY: SpaceData = { folders: [], files: { root: [] }, alerts: {}, sheets: {}, vendors: {} };

export interface SpaceView {
  id: number;
  kind: 'personal' | 'shared';
  name: string | null;
  role: SpaceRole;
  owner: { id: number; name: string };
  rev: number;
  data: SpaceData;
}

/**
 * Regras de acesso aos contratos.
 *
 * - Cada pessoa tem um espaço PESSOAL, visível só para ela.
 * - Uma pasta pode virar um espaço COMPARTILHADO, com membros "editor" ou "leitor".
 * - Toda leitura/gravação passa por require(): sem papel no espaço → 404 (nem a existência é revelada).
 * - Administradores NÃO enxergam o conteúdo de ninguém; só gerenciam contas.
 * - O conteúdo é guardado criptografado (AES-256-GCM) e amarrado ao id do espaço.
 */
export class SpaceService {
  constructor(
    private readonly spaces: SpaceRepository,
    private readonly users: UserRepository,
    private readonly files: FileStorageService,
    private readonly cipher: DataCipher,
    private readonly audit: AuditService,
  ) {}

  // ── leitura ─────────────────────────────────────────────
  ensurePersonal(user: { id: number; orgId: number }): number {
    return this.spaces.personalOf(user.id)?.id ?? this.spaces.create(user.orgId, 'personal', user.id, null);
  }

  list(user: AuthUser): SpaceView[] {
    this.ensurePersonal(user);
    return this.spaces.forUser(user.id).map((s) => this.view(s, s.role));
  }

  /** Confere o papel da pessoa no espaço. Quem não é membro recebe 404. */
  require(user: AuthUser, spaceId: number, need: Need): { space: SpaceRow; role: SpaceRole } {
    const space = this.spaces.find(spaceId);
    const role = space && space.orgId === user.orgId ? this.spaces.roleOf(spaceId, user.id) : null;
    if (!space || !role) throw HttpError.notFound('Espaço não encontrado');
    if (RANK[role] < NEED[need]) {
      throw HttpError.forbidden(need === 'owner' ? 'Só o dono da pasta pode fazer isso' : 'Você tem acesso somente para leitura nesta pasta');
    }
    return { space, role };
  }

  // ── gravação do conteúdo ───────────────────────────────
  save(user: AuthUser, spaceId: number, input: { rev: number } & SpaceData, ip?: string): { rev: number } {
    const { space } = this.require(user, spaceId, 'edit');
    const fIds = folderIds(input.folders);
    // documentos em pastas que não existem voltam para a raiz do espaço
    const files: Record<string, ContractDocument[]> = { root: [] };
    for (const [k, list] of Object.entries(input.files ?? {})) {
      const key = k === 'root' || fIds.has(k) ? k : 'root';
      (files[key] ??= []).push(...(list ?? []));
    }
    const newIds = documentIds(files);
    if (new Set(newIds).size !== newIds.length) throw HttpError.badRequest('Documento repetido');
    // um documento de outro espaço não pode ser "puxado" para cá (isso daria acesso ao arquivo dele)
    for (const id of newIds) {
      const owner = this.spaces.spaceOfDocument(id);
      if (owner !== null && owner !== spaceId) throw HttpError.forbidden('Um dos documentos pertence a outra pasta. Recarregue a página.');
    }
    const alerts: Record<string, number> = {};
    for (const [k, v] of Object.entries(input.alerts ?? {})) if (Number.isFinite(v) && (k === 'root' || k === '__global' || fIds.has(k))) alerts[k] = Math.round(v);
    // planilhas de pastas que não existem mais são descartadas
    const sheets: NonNullable<SpaceData['sheets']> = {};
    for (const [k, list] of Object.entries(input.sheets ?? {})) if ((k === 'root' || fIds.has(k)) && list?.length) sheets[k] = list;
    const vendors: NonNullable<SpaceData['vendors']> = {};
    for (const [k, v] of Object.entries(input.vendors ?? {})) if ((k === 'root' || fIds.has(k)) && v && Object.keys(v).length) vendors[k] = v;
    const data: SpaceData = { folders: input.folders, files, alerts, sheets, vendors };

    const prevIds = documentIds(this.decode(space).files);
    const removed = prevIds.filter((id) => !newIds.includes(id) && this.spaces.spaceOfDocument(id) === spaceId);
    const rev = this.spaces.transaction(() => {
      const r = this.spaces.saveData(spaceId, input.rev, this.encode(spaceId, data));
      if (r === null) return null;
      this.spaces.claimDocuments(spaceId, newIds);
      this.spaces.releaseDocuments(removed);
      return r;
    });
    if (rev === null) {
      throw HttpError.conflict('Esta pasta foi alterada por outra pessoa. Carregamos a versão mais recente.', { rev: this.spaces.find(spaceId)?.rev, spaceId });
    }
    removed.forEach((id) => this.files.remove(id));
    this.audit.record(user.orgId, user.id, 'space.save', { spaceId, rev, documents: newIds.length, removed: removed.length }, ip);
    return { rev };
  }

  // ── compartilhamento ───────────────────────────────────
  /** Transforma uma pasta em espaço compartilhado (a pasta sai do espaço de origem com tudo o que tem dentro). */
  shareFolder(user: AuthUser, fromSpaceId: number, folderId: string, rev: number, ip?: string): { spaceId: number; sourceRev: number } {
    const { space } = this.require(user, fromSpaceId, 'owner');
    if (space.rev !== rev) throw HttpError.conflict('A pasta foi alterada. Recarregue e tente de novo.', { rev: space.rev, spaceId: fromSpaceId });
    const src = this.decode(space);
    const node = detachFolder(src.folders, folderId);
    if (!node) throw HttpError.notFound('Pasta não encontrada');
    const ids = folderIds([node]);
    const files: Record<string, ContractDocument[]> = { root: src.files[node.id] ?? [] };
    const alerts: Record<string, number> = {};
    const sheets: NonNullable<SpaceData['sheets']> = {};
    const srcSheets = src.sheets ?? {};
    const vendors: NonNullable<SpaceData['vendors']> = {};
    const srcVendors = src.vendors ?? {};
    for (const id of ids) {
      if (id !== node.id && src.files[id]) files[id] = src.files[id]!;
      delete src.files[id];
      if (src.alerts[id] !== undefined) { alerts[id === node.id ? 'root' : id] = src.alerts[id]!; delete src.alerts[id]; }
      if (srcSheets[id]) { sheets[id === node.id ? 'root' : id] = srcSheets[id]!; delete srcSheets[id]; }
      if (srcVendors[id]) { vendors[id === node.id ? 'root' : id] = srcVendors[id]!; delete srcVendors[id]; }
    }
    src.sheets = srcSheets;
    src.vendors = srcVendors;
    const moved = documentIds(files);
    const data: SpaceData = { folders: node.children ?? [], files, alerts, sheets, vendors };

    const result = this.spaces.transaction(() => {
      const sourceRev = this.spaces.saveData(fromSpaceId, rev, this.encode(fromSpaceId, src));
      if (sourceRev === null) throw HttpError.conflict('A pasta foi alterada. Recarregue e tente de novo.');
      const id = this.spaces.create(user.orgId, 'shared', user.id, null);
      this.spaces.setName(id, this.cipher.encryptText(node.name, `space-name:${id}`));
      this.spaces.saveData(id, 0, this.encode(id, data));
      this.spaces.claimDocuments(id, moved);
      this.files.moveTo(id, moved);
      return { spaceId: id, sourceRev };
    });
    this.audit.record(user.orgId, user.id, 'space.share', { spaceId: result.spaceId, documents: moved.length }, ip);
    return result;
  }

  rename(user: AuthUser, spaceId: number, name: string, ip?: string): void {
    const { space } = this.require(user, spaceId, 'owner');
    if (space.kind !== 'shared') throw HttpError.badRequest('Só pastas compartilhadas têm nome próprio');
    this.spaces.setName(spaceId, this.cipher.encryptText(name, `space-name:${spaceId}`));
    this.audit.record(user.orgId, user.id, 'space.rename', { spaceId }, ip);
  }

  deleteSpace(user: AuthUser, spaceId: number, ip?: string): void {
    const { space } = this.require(user, spaceId, 'owner');
    if (space.kind !== 'shared') throw HttpError.badRequest('O espaço pessoal não pode ser excluído');
    const stored = this.files.inSpace(spaceId);
    this.spaces.transaction(() => this.spaces.delete(spaceId));
    stored.forEach((f) => this.files.remove(f.documentId));
    this.audit.record(user.orgId, user.id, 'space.delete', { spaceId, files: stored.length }, ip);
  }

  members(user: AuthUser, spaceId: number) {
    this.require(user, spaceId, 'read');
    return this.spaces.members(spaceId);
  }

  addMember(user: AuthUser, spaceId: number, email: string, role: 'editor' | 'viewer', ip?: string) {
    const { space } = this.require(user, spaceId, 'owner');
    if (space.kind !== 'shared') throw HttpError.badRequest('Compartilhe uma pasta para adicionar pessoas');
    const target = this.users.findByEmail(email);
    if (!target || target.orgId !== user.orgId || !target.active || target.pending) {
      throw HttpError.notFound('Não encontramos uma conta ativa com este e-mail na organização');
    }
    if (target.id === user.id) throw HttpError.badRequest('Você já é o dono desta pasta');
    if (this.spaces.roleOf(spaceId, target.id) === 'owner') throw HttpError.badRequest('Esta pessoa é a dona da pasta');
    this.spaces.setMember(spaceId, target.id, role, user.id);
    this.audit.record(user.orgId, user.id, 'member.add', { spaceId, userId: target.id, role }, ip);
    return this.spaces.members(spaceId);
  }

  updateMember(user: AuthUser, spaceId: number, userId: number, role: 'editor' | 'viewer', ip?: string) {
    this.require(user, spaceId, 'owner');
    const cur = this.spaces.roleOf(spaceId, userId);
    if (!cur) throw HttpError.notFound('Membro não encontrado');
    if (cur === 'owner') throw HttpError.badRequest('O papel do dono não pode ser alterado');
    this.spaces.setMember(spaceId, userId, role, user.id);
    this.audit.record(user.orgId, user.id, 'member.role', { spaceId, userId, role }, ip);
    return this.spaces.members(spaceId);
  }

  /** O dono remove alguém; qualquer membro pode sair por conta própria. */
  removeMember(user: AuthUser, spaceId: number, userId: number, ip?: string) {
    const self = userId === user.id;
    this.require(user, spaceId, self ? 'read' : 'owner');
    const cur = this.spaces.roleOf(spaceId, userId);
    if (!cur) throw HttpError.notFound('Membro não encontrado');
    if (cur === 'owner') throw HttpError.badRequest('O dono não pode ser removido. Exclua a pasta ou transfira a titularidade.');
    this.spaces.removeMember(spaceId, userId);
    this.audit.record(user.orgId, user.id, self ? 'member.leave' : 'member.remove', { spaceId, userId }, ip);
  }

  // ── arquivos ───────────────────────────────────────────
  uploadFile(user: AuthUser, spaceId: number, documentId: string, body: Buffer, name: string | null, ip?: string) {
    this.require(user, spaceId, 'edit');
    if (!/^[\w.-]{1,120}$/.test(documentId)) throw HttpError.badRequest('Identificador de documento inválido');
    const owner = this.spaces.spaceOfDocument(documentId) ?? this.files.meta(documentId)?.spaceId ?? null;
    if (owner !== null && owner !== spaceId) throw HttpError.forbidden('Este documento pertence a outra pasta');
    const meta = this.files.save(spaceId, user.id, documentId, body, name);
    this.spaces.claimDocuments(spaceId, [documentId]);
    this.audit.record(user.orgId, user.id, 'file.upload', { spaceId, documentId, size: meta.size }, ip);
    return meta;
  }

  /** Confere a permissão sobre o documento a partir do espaço dono dele. */
  documentAccess(user: AuthUser, documentId: string, need: Need): number {
    const spaceId = this.spaces.spaceOfDocument(documentId) ?? this.files.meta(documentId)?.spaceId;
    if (!spaceId) throw HttpError.notFound('Arquivo não encontrado');
    try { this.require(user, spaceId, need); }
    catch (e) { if (e instanceof HttpError && e.status === 404) throw HttpError.notFound('Arquivo não encontrado'); throw e; }
    return spaceId;
  }

  readFile(user: AuthUser, documentId: string, ip?: string) {
    const spaceId = this.documentAccess(user, documentId, 'read');
    const file = this.files.read(documentId);
    this.audit.record(user.orgId, user.id, 'file.view', { spaceId, documentId }, ip);
    return file;
  }

  // ── administração ──────────────────────────────────────
  /**
   * Quando alguém sai da empresa: os espaços dessa pessoa passam para outra.
   * Exige a conta de origem DESATIVADA, para que o recurso não sirva para espiar quem está ativo.
   */
  transferOwnership(admin: AuthUser, fromId: number, toId: number, ip?: string): { spaces: number } {
    const from = this.users.findById(fromId);
    const to = this.users.findById(toId);
    if (!from || from.orgId !== admin.orgId || !to || to.orgId !== admin.orgId) throw HttpError.notFound('Usuário não encontrado');
    if (from.active && !from.pending) throw HttpError.badRequest('Desative a conta antes de transferir os arquivos dela');
    if (!to.active || to.pending || to.id === from.id) throw HttpError.badRequest('Escolha uma conta ativa para receber os arquivos');
    const owned = this.spaces.ownedBy(fromId);
    this.spaces.transaction(() => {
      for (const s of owned) {
        if (s.kind === 'personal') this.spaces.convertToShared(s.id, toId, this.cipher.encryptText(`Arquivos de ${from.name}`, `space-name:${s.id}`));
        else this.spaces.setOwner(s.id, toId);
        this.spaces.removeMember(s.id, fromId);
        this.spaces.setMember(s.id, toId, 'owner', admin.id);
      }
    });
    this.audit.record(admin.orgId, admin.id, 'user.transfer', { from: fromId, to: toId, spaces: owned.length }, ip);
    return { spaces: owned.length };
  }

  // ── LGPD: portabilidade ────────────────────────────────
  exportFor(user: AuthUser) {
    const u = this.users.findById(user.id)!;
    return {
      generatedAt: new Date().toISOString(),
      account: { ...strip(u), terms: this.users.termsOf(user.id) },
      spaces: this.spaces.forUser(user.id).map((s) => {
        const v = this.view(s, s.role);
        return { id: v.id, kind: v.kind, name: v.name, role: v.role, owner: v.owner.name, ...(s.role === 'owner' ? { content: v.data } : {}) };
      }),
      activity: this.audit.byUser(user.id),
    };
  }

  /** Indicadores dos espaços que a pessoa pode ver. */
  summary(user: AuthUser) {
    const today = new Date().toISOString().slice(0, 10);
    const in90 = new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10);
    const docs = this.list(user).flatMap((s) => Object.values(s.data.files).flat());
    const iso = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const count = (t: string) => docs.filter((d) => d.contractType === t).length;
    return {
      generatedAt: new Date().toISOString(),
      documents: docs.length,
      contracts: count('Principal'), amendments: count('Aditivo'), terminations: count('Distrato'),
      past_end_date: docs.filter((d) => { const e = iso(d.endDate); return e && e < today; }).length,
      unread: docs.filter((d) => d.processing === 'pending').length,
      monthlyValue: docs.reduce((a, d) => a + (moneyToCents(d.value) ?? 0), 0) / 100,
      upcoming: docs.filter((d) => { const e = iso(d.endDate); return e && e >= today && e <= in90; })
        .map((d) => ({ id: d.id, name: d.name, endDate: d.endDate })).slice(0, 50),
    };
  }

  // ── auxiliares ─────────────────────────────────────────
  private view(s: SpaceRow, role: SpaceRole): SpaceView {
    const owner = this.users.findById(s.ownerId);
    return {
      id: s.id, kind: s.kind, role, rev: s.rev,
      name: s.kind === 'shared' ? this.cipher.decryptText(s.nameEnc, `space-name:${s.id}`) : null,
      owner: { id: s.ownerId, name: owner?.name ?? '—' },
      data: this.decode(s),
    };
  }

  decode(s: SpaceRow): SpaceData {
    if (!s.dataEnc) return structuredClone(EMPTY);
    const d = this.cipher.decryptJson<SpaceData>(s.dataEnc, `space:${s.id}`);
    return { folders: d.folders ?? [], files: d.files ?? { root: [] }, alerts: d.alerts ?? {}, sheets: d.sheets ?? {}, vendors: d.vendors ?? {} };
  }

  encode(spaceId: number, data: SpaceData): Buffer {
    return this.cipher.encryptJson(data, `space:${spaceId}`);
  }
}
