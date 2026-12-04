import type { Request, Response } from 'express';
import { UserRepository } from '../repositories/UserRepository.js';
import { AuditService } from '../services/AuditService.js';
import { AuthService } from '../services/AuthService.js';
import { SpaceService } from '../services/SpaceService.js';
import { HttpError } from '../utils/HttpError.js';
import { resetPasswordSchema, transferSchema, updateUserSchema } from './schemas.js';

/** Administração de contas. O administrador NÃO tem acesso ao conteúdo dos contratos de ninguém. */
export class UserController {
  constructor(
    private readonly users: UserRepository,
    private readonly auth: AuthService,
    private readonly spaces: SpaceService,
    private readonly audit: AuditService,
  ) {}

  private target(req: Request) {
    const id = Number(req.params.id);
    const t = this.users.findById(id);
    if (!t || t.orgId !== req.user!.orgId) throw HttpError.notFound('Usuário não encontrado');
    return t;
  }

  list = (req: Request, res: Response) => {
    res.json({ users: this.users.listByOrg(req.user!.orgId) });
  };

  /** Busca de colegas para compartilhar uma pasta (qualquer usuário; só nome e e-mail). */
  directory = (req: Request, res: Response) => {
    const q = String(req.query.q ?? '').trim().toLowerCase();
    if (q.length < 3) return res.json({ users: [] });
    res.json({ users: this.users.directory(req.user!.orgId, q.slice(0, 100)).filter((u) => u.id !== req.user!.id) });
  };

  update = (req: Request, res: Response) => {
    const t = this.target(req);
    const body = updateUserSchema.parse(req.body);
    if (t.id === req.user!.id && (body.role === 'user' || body.active === false)) {
      throw HttpError.badRequest('Você não pode remover seu próprio acesso de administrador');
    }
    this.users.update(t.id, body);
    this.audit.record(req.user!.orgId, req.user!.id, 'user.update', { id: t.id, ...body }, req.ip);
    res.status(204).end();
  };

  approve = (req: Request, res: Response) => {
    const t = this.target(req);
    if (!t.pending) throw HttpError.badRequest('Esta conta já foi aprovada');
    this.users.approve(t.id);
    this.audit.record(req.user!.orgId, req.user!.id, 'user.approve', { id: t.id }, req.ip);
    res.status(204).end();
  };

  resetPassword = async (req: Request, res: Response) => {
    const { password } = resetPasswordSchema.parse(req.body);
    await this.auth.resetPassword(req.user!, Number(req.params.id), password, req.ip);
    res.status(204).end();
  };

  transfer = (req: Request, res: Response) => {
    const t = this.target(req);
    const { toUserId } = transferSchema.parse(req.body);
    res.json(this.spaces.transferOwnership(req.user!, t.id, toUserId, req.ip));
  };

  auditLog = (req: Request, res: Response) => {
    res.json({ entries: this.audit.recent(req.user!.orgId, Math.min(Number(req.query.limit) || 100, 500)) });
  };
}
