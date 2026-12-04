import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { StoredFile } from '../models/index.js';
import { FileRepository } from '../repositories/FileRepository.js';
import type { DataCipher } from '../utils/crypto.js';
import { HttpError } from '../utils/HttpError.js';

/** Tipos aceitos, conferidos pelo conteúdo real do arquivo (assinatura), e não só pela extensão. */
function detectType(body: Buffer): string | null {
  if (body.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (body[0] === 0x50 && body[1] === 0x4b && body[2] === 0x03 && body[3] === 0x04) {
    // DOCX é um ZIP que contém word/document.xml
    return body.includes(Buffer.from('word/')) ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : null;
  }
  if (body.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return 'application/msword';
  return null;
}

/**
 * Guarda os arquivos originais dos contratos em disco, CRIPTOGRAFADOS (AES-256-GCM),
 * com nome aleatório. Quem tem acesso ao disco não consegue ler nem identificar os contratos.
 * A checagem de permissão é feita antes, no SpaceService.
 */
export class FileStorageService {
  constructor(private readonly repo: FileRepository, private readonly baseDir: string, private readonly cipher: DataCipher) {
    fs.mkdirSync(baseDir, { recursive: true });
  }

  save(spaceId: number, userId: number, documentId: string, body: Buffer, originalName: string | null): StoredFile {
    if (!body?.length) throw HttpError.badRequest('Arquivo vazio');
    const mime = detectType(body);
    if (!mime) throw HttpError.badRequest('Formato não suportado. Envie PDF, DOC ou DOCX.');
    const old = this.repo.find(documentId);
    const storageKey = crypto.randomBytes(24).toString('hex');
    fs.writeFileSync(this.pathOf(storageKey), this.cipher.encrypt(body, `file:${documentId}`), { mode: 0o600 });
    this.repo.upsert({
      documentId, spaceId, mime, size: body.length, storageKey, uploadedBy: userId,
      nameEnc: this.cipher.encryptText(originalName ? originalName.slice(0, 255) : null, `filename:${documentId}`),
    });
    if (old && old.storageKey !== storageKey) fs.rmSync(this.pathOf(old.storageKey), { force: true });
    return this.repo.find(documentId)!;
  }

  meta(documentId: string): StoredFile | undefined {
    return this.repo.find(documentId);
  }

  /** Devolve o arquivo já descriptografado (a permissão deve ter sido conferida antes). */
  read(documentId: string): { meta: StoredFile; body: Buffer; name: string | null } {
    const meta = this.repo.find(documentId);
    if (!meta || !fs.existsSync(this.pathOf(meta.storageKey))) throw HttpError.notFound('Arquivo não encontrado');
    let body: Buffer;
    try { body = this.cipher.decrypt(fs.readFileSync(this.pathOf(meta.storageKey)), `file:${documentId}`); }
    catch { throw new HttpError(500, 'Não foi possível abrir o arquivo (chave de criptografia diferente ou arquivo danificado)'); }
    return { meta, body, name: this.cipher.decryptText(meta.nameEnc, `filename:${documentId}`) };
  }

  remove(documentId: string): void {
    const meta = this.repo.find(documentId);
    if (meta) fs.rmSync(this.pathOf(meta.storageKey), { force: true });
    this.repo.delete(documentId);
  }

  moveTo(spaceId: number, ids: string[]): void {
    this.repo.moveTo(spaceId, ids);
  }

  inSpace(spaceId: number): StoredFile[] {
    return this.repo.inSpace(spaceId);
  }

  /** Grava um arquivo antigo (sem criptografia) no formato novo. Usado só na migração. */
  importLegacy(spaceId: number, userId: number, documentId: string, legacyPath: string, mime: string, name: string | null): void {
    if (!fs.existsSync(legacyPath)) return;
    const body = fs.readFileSync(legacyPath);
    const storageKey = crypto.randomBytes(24).toString('hex');
    fs.writeFileSync(this.pathOf(storageKey), this.cipher.encrypt(body, `file:${documentId}`), { mode: 0o600 });
    this.repo.upsert({ documentId, spaceId, mime, size: body.length, storageKey, uploadedBy: userId, nameEnc: this.cipher.encryptText(name, `filename:${documentId}`) });
    fs.rmSync(legacyPath, { force: true });
  }

  private pathOf(key: string): string {
    if (!/^[a-f0-9]{48}$/.test(key)) throw new Error('chave de armazenamento inválida');
    return path.join(this.baseDir, key + '.enc');
  }
}
