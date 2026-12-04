import type { NextFunction, Request, Response } from 'express';
import { HttpError } from './HttpError.js';

/**
 * Limitador simples em memória (janela fixa). Suficiente para um único servidor;
 * com vários servidores, troque por Redis.
 */
export class RateLimiter {
  private readonly hits = new Map<string, { n: number; reset: number }>();
  constructor(private readonly max: number, private readonly windowMs: number) {}

  /** Conta uma ocorrência; devolve false quando passou do limite. */
  hit(key: string): boolean {
    const now = Date.now();
    let e = this.hits.get(key);
    if (!e || e.reset <= now) { e = { n: 0, reset: now + this.windowMs }; this.hits.set(key, e); }
    e.n++;
    if (this.hits.size > 50_000) this.sweep(now);
    return e.n <= this.max;
  }

  blocked(key: string): boolean {
    const e = this.hits.get(key);
    return !!e && e.reset > Date.now() && e.n >= this.max;
  }

  clear(key: string): void { this.hits.delete(key); }

  retryAfter(key: string): number {
    const e = this.hits.get(key);
    return e ? Math.max(1, Math.ceil((e.reset - Date.now()) / 1000)) : 1;
  }

  private sweep(now: number) { for (const [k, e] of this.hits) if (e.reset <= now) this.hits.delete(k); }
}

/** Middleware: limita requisições por IP (ou por usuário, quando autenticado). */
export const limit = (limiter: RateLimiter, msg = 'Muitas requisições. Aguarde um pouco e tente novamente.') =>
  (req: Request, res: Response, next: NextFunction) => {
    const key = req.user ? `u:${req.user.id}` : `ip:${req.ip}`;
    if (!limiter.hit(key)) { res.setHeader('Retry-After', String(limiter.retryAfter(key))); return next(new HttpError(429, msg)); }
    next();
  };
