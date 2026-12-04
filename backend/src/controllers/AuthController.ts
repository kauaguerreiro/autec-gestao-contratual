import type { Request, Response } from 'express';
import { clearSessionCookie, setSessionCookie } from '../middlewares/auth.js';
import { AuthService, type AuthResult } from '../services/AuthService.js';
import { OAuthService } from '../services/OAuthService.js';
import { SpaceService } from '../services/SpaceService.js';
import { changePasswordSchema, loginSchema, oauthSchema, registerSchema } from './schemas.js';

export class AuthController {
  constructor(private readonly auth: AuthService, private readonly oauth: OAuthService, private readonly spaces: SpaceService) {}

  /** O token vai só no cookie httpOnly; o corpo da resposta não o inclui. */
  private reply(res: Response, r: AuthResult, status = 200) {
    if (r.pending || !r.token) return res.status(202).json({ pending: true, user: r.user });
    setSessionCookie(res, r.token);
    this.spaces.ensurePersonal(r.user);
    return res.status(status).json({ user: r.user });
  }

  oauthLogin = async (req: Request, res: Response) => {
    const { provider, idToken } = oauthSchema.parse(req.body);
    const identity = await this.oauth.verify(provider, idToken);
    this.reply(res, await this.auth.loginWithProvider(identity, req.ip));
  };

  register = async (req: Request, res: Response) => {
    const { name, email, password, acceptTerms } = registerSchema.parse(req.body);
    this.reply(res, await this.auth.register(name, email, password, acceptTerms, req.ip), 201);
  };

  login = async (req: Request, res: Response) => {
    const { email, password } = loginSchema.parse(req.body);
    this.reply(res, await this.auth.login(email, password, req.ip));
  };

  logout = (_req: Request, res: Response) => {
    clearSessionCookie(res);
    res.status(204).end();
  };

  logoutAll = (req: Request, res: Response) => {
    this.auth.logoutAll(req.user!, req.ip);
    clearSessionCookie(res);
    res.status(204).end();
  };

  me = (req: Request, res: Response) => {
    res.json({ user: this.auth.me(req.user!.id) });
  };

  acceptTerms = (req: Request, res: Response) => {
    this.auth.acceptTerms(req.user!, req.ip);
    res.status(204).end();
  };

  changePassword = async (req: Request, res: Response) => {
    const { current, next } = changePasswordSchema.parse(req.body);
    setSessionCookie(res, await this.auth.changePassword(req.user!.id, current, next, req.ip));
    res.status(204).end();
  };

  /** LGPD: a pessoa baixa os dados dela (portabilidade). */
  exportData = (req: Request, res: Response) => {
    const data = this.spaces.exportFor(req.user!);
    this.auth.recordExport(req.user!, req.ip);
    res.setHeader('Content-Disposition', 'attachment; filename="meus-dados-autec.json"');
    res.json(data);
  };
}
