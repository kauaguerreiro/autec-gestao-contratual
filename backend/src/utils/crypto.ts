import crypto from 'node:crypto';

/**
 * Criptografia dos dados em repouso (AES-256-GCM, autenticada).
 *
 * Formato: [versão 1 byte][IV 12 bytes][tag 16 bytes][conteúdo cifrado]
 * - IV aleatório a cada gravação; a tag impede que o conteúdo seja alterado sem ser detectado.
 * - "context" (AAD) amarra o conteúdo ao seu dono, por ex. "space:12" ou "file:abc":
 *   um texto cifrado copiado para outro registro não abre.
 * - A chave é derivada (HKDF-SHA256) do segredo DATA_ENCRYPTION_KEY, que nunca vai ao banco.
 */
const VERSION = 1;

export class DataCipher {
  private readonly key: Buffer;

  constructor(secret: string) {
    if (!secret) throw new Error('Chave de criptografia ausente');
    this.key = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.from('autec'), Buffer.from('autec-data-v1'), 32));
  }

  encrypt(plain: Buffer, context: string): Buffer {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    c.setAAD(Buffer.from(context, 'utf8'));
    const body = Buffer.concat([c.update(plain), c.final()]);
    return Buffer.concat([Buffer.from([VERSION]), iv, c.getAuthTag(), body]);
  }

  decrypt(data: Buffer, context: string): Buffer {
    if (!data || data.length < 29 || data[0] !== VERSION) throw new Error('Conteúdo criptografado inválido');
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, data.subarray(1, 13));
    d.setAAD(Buffer.from(context, 'utf8'));
    d.setAuthTag(data.subarray(13, 29));
    return Buffer.concat([d.update(data.subarray(29)), d.final()]);
  }

  encryptJson(value: unknown, context: string): Buffer {
    return this.encrypt(Buffer.from(JSON.stringify(value), 'utf8'), context);
  }

  decryptJson<T>(data: Buffer, context: string): T {
    return JSON.parse(this.decrypt(data, context).toString('utf8')) as T;
  }

  encryptText(text: string | null, context: string): string | null {
    return text == null ? null : this.encrypt(Buffer.from(text, 'utf8'), context).toString('base64');
  }

  decryptText(b64: string | null, context: string): string | null {
    if (b64 == null) return null;
    try { return this.decrypt(Buffer.from(b64, 'base64'), context).toString('utf8'); } catch { return null; }
  }
}
