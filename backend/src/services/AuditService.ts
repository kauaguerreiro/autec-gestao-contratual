import { AuditRepository } from '../repositories/AuditRepository.js';

/** Registra ações relevantes (logins, acessos a arquivos, compartilhamentos) para auditoria. Nunca grava conteúdo de contratos. */
export class AuditService {
  constructor(private readonly repo: AuditRepository) {}

  record(orgId: number | null, userId: number | null, action: string, detail?: unknown, ip?: string | null): void {
    try {
      this.repo.log(orgId, userId, action, detail, ip);
    } catch {
      /* auditoria nunca deve derrubar a requisição */
    }
  }

  recent(orgId: number, limit?: number) {
    return this.repo.recent(orgId, limit);
  }

  byUser(userId: number) {
    return this.repo.byUser(userId);
  }

  purge(days: number): number {
    return this.repo.purgeOlderThan(days);
  }
}
