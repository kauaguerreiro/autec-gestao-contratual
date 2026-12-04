import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import type { AuthUser, Role } from '../models/index.js';
import type { AuthService } from '../services/AuthService.js';
import { HttpError } from '../utils/HttpError.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request { user?: AuthUser }
  }
}

export const SESSION_COOKIE = 'autec_session';
export const CSRF_HEADER = 'x-autec-csrf';

function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

/**
 * Sessão em cookie httpOnly (o JavaScript da página não consegue ler o token, o que protege contra roubo por XSS),
 * Secure em produção e SameSite=Strict. Em requisições que alteram dados, exige também o cabeçalho
 * x-autec-csrf, que um site de terceiros não consegue enviar (proteção contra CSRF).
 */
export function setSessionCookie(res: Response, token: string) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true, secure: env.isProd, sameSite: 'strict', path: '/api', maxAge: sessionMaxAgeMs(),
  });
}
export function clearSessionCookie(res: Response) {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, secure: env.isProd, sameSite: 'strict', path: '/api' });
}
function sessionMaxAgeMs(): number {
  const m = /^(\d+)\s*([smhd])$/.exec(env.jwtExpiresIn);
  const mult: Record<string, number> = { s: 1e3, m: 6e4, h: 36e5, d: 864e5 };
  return m ? Number(m[1]) * mult[m[2]!]! : 8 * 36e5;
}

/** Exige sessão válida (cookie ou cabeçalho Authorization: Bearer, este para integrações e testes). */
export const authenticate = (auth: AuthService) => (req: Request, _res: Response, next: NextFunction) => {
  const h = req.headers.authorization || '';
  const bearer = h.startsWith('Bearer ') ? h.slice(7) : '';
  const cookie = readCookie(req, SESSION_COOKIE);
  const token = bearer || cookie;
  if (!token) return next(HttpError.unauthorized());
  if (!bearer && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.header(CSRF_HEADER) !== '1') {
    return next(HttpError.forbidden('Requisição bloqueada por segurança (CSRF). Recarregue a página.'));
  }
  try {
    req.user = auth.verify(token);
    next();
  } catch (e) {
    next(e);
  }
};

/** Restringe a rota a determinados perfis. */
export const requireRole = (...roles: Role[]) => (req: Request, _res: Response, next: NextFunction) => {
  if (!req.user || !roles.includes(req.user.role)) return next(HttpError.forbidden());
  next();
};
