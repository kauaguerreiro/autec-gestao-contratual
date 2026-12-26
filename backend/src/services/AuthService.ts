import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import type { AuthUser, User } from '../models/index.js';
import { OrganizationRepository } from '../repositories/OrganizationRepository.js';
import { UserRepository, strip, type UserWithHashRow } from '../repositories/UserRepository.js';
import { HttpError } from '../utils/HttpError.js';
import { RateLimiter } from '../utils/rateLimit.js';
import { AuditService } from './AuditService.js';

export interface AuthResult { token: string | null; user: User; pending?: boolean }

const BCRYPT_COST = 12;
// usado quando o e-mail não existe, para o tempo de resposta não revelar quais contas existem
const DUMMY_HASH = bcrypt.hashSync('autec-dummy-password', BCRYPT_COST);

/** Senha: mínimo de 10 caracteres, com letras e números. */
export function passwordProblem(p: string): string | null {
  if (p.length < 10) return 'Use pelo menos 10 caracteres';
  if (!/[a-zA-Z]/.test(p) || !/\d/.test(p)) return 'Use letras e números';
  if (/^(.)\1+$/.test(p)) return 'Senha fraca demais';
  return null;
}

export function emailAllowed(email: string): boolean {
  if (!env.allowedEmailDomains.length) return true;
  const domain = email.toLowerCase().split('@')[1] ?? '';
  return env.allowedEmailDomains.includes(domain);
}

/**
 * Cadastro, login e sessões.
 * - A primeira pessoa cadastrada cria a organização e vira administradora.
 * - As demais ficam "aguardando aprovação" só se REQUIRE_APPROVAL=true; no padrão, entram direto.
 * - A sessão é um JWT com "versão": trocar a senha, desativar ou sair de todos os aparelhos invalida as sessões antigas.
 */
export class AuthService {
  /** 5 tentativas erradas por e-mail+IP e 30 por IP a cada 15 minutos. */
  private readonly failsByAccount = new RateLimiter(5, 15 * 60_000);
  private readonly failsByIp = new RateLimiter(30, 15 * 60_000);

  constructor(
    private readonly users: UserRepository,
    private readonly orgs: OrganizationRepository,
    private readonly audit: AuditService,
  ) {}

  async register(name: string, email: string, password: string, acceptTerms: boolean, ip?: string): Promise<AuthResult> {
    if (!acceptTerms) throw HttpError.badRequest('É preciso aceitar os Termos de Uso e a Política de Privacidade');
    const problem = passwordProblem(password);
    if (problem) throw HttpError.badRequest(problem, { password: [problem] });
    const isFirst = this.users.count() === 0;
    if (!isFirst && !env.allowSignup) throw HttpError.forbidden('Cadastro desativado. Peça acesso ao administrador.');
    if (!emailAllowed(email)) throw HttpError.forbidden(`Use seu e-mail corporativo (${env.allowedEmailDomains.map((d) => '@' + d).join(', ')})`);
    if (this.users.findByEmail(email)) throw HttpError.conflict('Este e-mail já está cadastrado');

    const orgId = this.orgs.first()?.id ?? this.orgs.create(env.orgName);
    const pending = !isFirst && env.requireApproval;
    const user = this.users.create({
      orgId, name: name.trim(), email, passwordHash: await bcrypt.hash(password, BCRYPT_COST),
      role: isFirst ? 'admin' : 'user', initials: initialsOf(name), pending, termsVersion: env.termsVersion,
    });
    this.audit.record(orgId, user.id, 'auth.register', { role: user.role, pending }, ip);
    if (pending) return { token: null, user: strip(user), pending: true };
    this.users.touchLogin(user.id);
    return { token: this.sign(user), user: strip(user) };
  }

  async login(email: string, password: string, ip = '?'): Promise<AuthResult> {
    const key = `${email}|${ip}`;
    if (this.failsByAccount.blocked(key) || this.failsByIp.blocked(ip)) {
      throw new HttpError(429, 'Muitas tentativas. Aguarde 15 minutos e tente novamente.');
    }
    const user = this.users.findByEmail(email);
    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) {
      this.failsByAccount.hit(key); this.failsByIp.hit(ip);
      this.audit.record(user?.orgId ?? null, user?.id ?? null, 'auth.login_failed', { email }, ip);
      throw HttpError.unauthorized('E-mail ou senha incorretos');
    }
    this.failsByAccount.clear(key);
    this.checkCanEnter(user);
    this.users.touchLogin(user.id);
    this.audit.record(user.orgId, user.id, 'auth.login', undefined, ip);
    return { token: this.sign(user), user: strip(user) };
  }

  /**
   * Login com Google/Microsoft (e-mail já verificado pelo provedor).
   * Contas novas de um domínio permitido entram direto; sem lista de domínios, aguardam aprovação.
   */
  async loginWithProvider(identity: { provider: string; email: string; name: string }, ip?: string): Promise<AuthResult> {
    if (!identity.email) throw HttpError.badRequest('A conta não informou um e-mail');
    if (!emailAllowed(identity.email)) throw HttpError.forbidden('Entre com sua conta corporativa');
    let user = this.users.findByEmail(identity.email);
    if (!user) {
      const isFirst = this.users.count() === 0;
      if (!isFirst && !env.allowSignup) throw HttpError.forbidden('Seu e-mail ainda não tem acesso ao Autec. Peça ao administrador.');
      const orgId = this.orgs.first()?.id ?? this.orgs.create(env.orgName);
      const pending = !isFirst && env.requireApproval && !env.allowedEmailDomains.length;
      user = this.users.create({
        orgId, name: identity.name || identity.email, email: identity.email,
        // senha aleatória e desconhecida: a conta só entra pelo provedor (ou após redefinição pelo admin)
        passwordHash: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), BCRYPT_COST),
        role: isFirst ? 'admin' : 'user', initials: initialsOf(identity.name || identity.email),
        provider: identity.provider, pending, termsVersion: null,
      });
      this.audit.record(orgId, user.id, 'auth.register', { provider: identity.provider, pending }, ip);
      if (pending) return { token: null, user: strip(user), pending: true };
    }
    this.checkCanEnter(user);
    this.users.touchLogin(user.id);
    this.audit.record(user.orgId, user.id, 'auth.login', { provider: identity.provider }, ip);
    return { token: this.sign(user), user: strip(user) };
  }

  me(id: number): User & { termsVersion: string | null; termsCurrent: string } {
    const user = this.users.findById(id);
    if (!user || !user.active || user.pending) throw HttpError.unauthorized('Sessão expirada');
    return { ...strip(user), termsVersion: this.users.termsOf(id).version, termsCurrent: env.termsVersion };
  }

  acceptTerms(user: AuthUser, ip?: string): void {
    this.users.acceptTerms(user.id, env.termsVersion);
    this.audit.record(user.orgId, user.id, 'auth.terms_accepted', { version: env.termsVersion }, ip);
  }

  async changePassword(id: number, current: string, next: string, ip?: string): Promise<string> {
    const user = this.users.findById(id);
    if (!user || !(await bcrypt.compare(current, user.passwordHash))) throw HttpError.badRequest('Senha atual incorreta');
    const problem = passwordProblem(next);
    if (problem) throw HttpError.badRequest(problem);
    this.users.updatePassword(id, await bcrypt.hash(next, BCRYPT_COST));
    this.audit.record(user.orgId, id, 'auth.password_changed', undefined, ip);
    return this.sign(this.users.findById(id)!); // as outras sessões caem; esta continua
  }

  /** Redefinição feita por um administrador (substitui o "esqueci a senha" sem e-mail). */
  async resetPassword(admin: AuthUser, userId: number, next: string, ip?: string): Promise<void> {
    const user = this.users.findById(userId);
    if (!user || user.orgId !== admin.orgId) throw HttpError.notFound('Usuário não encontrado');
    const problem = passwordProblem(next);
    if (problem) throw HttpError.badRequest(problem);
    this.users.updatePassword(userId, await bcrypt.hash(next, BCRYPT_COST));
    this.audit.record(admin.orgId, admin.id, 'auth.password_reset', { userId }, ip);
  }

  recordExport(user: AuthUser, ip?: string): void {
    this.audit.record(user.orgId, user.id, 'data.export', undefined, ip);
  }

  logoutAll(user: AuthUser, ip?: string): void {
    this.users.revokeSessions(user.id);
    this.audit.record(user.orgId, user.id, 'auth.logout_all', undefined, ip);
  }

  /** Valida o token E confere no banco se a conta segue ativa e se a sessão não foi revogada. */
  verify(token: string): AuthUser {
    let p: any;
    try { p = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] }); }
    catch { throw HttpError.unauthorized('Sessão expirada. Entre novamente.'); }
    const user = this.users.findById(Number(p.sub));
    if (!user || !user.active || user.pending || user.tokenVersion !== p.tv) throw HttpError.unauthorized('Sessão encerrada. Entre novamente.');
    return { id: user.id, orgId: user.orgId, role: user.role, email: user.email, name: user.name };
  }

  private checkCanEnter(user: UserWithHashRow): void {
    if (user.pending) throw HttpError.forbidden('Sua conta está aguardando a aprovação de um administrador.');
    if (!user.active) throw HttpError.forbidden('Seu acesso está desativado. Fale com o administrador.');
  }

  private sign(u: UserWithHashRow): string {
    return jwt.sign({ org: u.orgId, tv: u.tokenVersion }, env.jwtSecret, {
      subject: String(u.id), algorithm: 'HS256',
      expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn'],
    });
  }
}

export function initialsOf(name: string): string {
  return name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
}
