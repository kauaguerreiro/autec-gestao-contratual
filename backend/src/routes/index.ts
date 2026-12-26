import express, { Router } from 'express';
import { env } from '../config/env.js';
import type { Container } from '../container.js';
import { AiController } from '../controllers/AiController.js';
import { AuthController } from '../controllers/AuthController.js';
import { NotificationController } from '../controllers/NotificationController.js';
import { SpaceController } from '../controllers/SpaceController.js';
import { UserController } from '../controllers/UserController.js';
import { authenticate, requireRole } from '../middlewares/auth.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { RateLimiter, limit } from '../utils/rateLimit.js';

/** Todas as rotas da API, sob o prefixo /api. Veja docs/API.md. */
export function buildRoutes({ services, repos }: Container): Router {
  const r = Router();
  const auth = authenticate(services.auth);
  const json = (l = '100kb') => express.json({ limit: l });

  const authCtl = new AuthController(services.auth, services.oauth, services.spaces);
  const userCtl = new UserController(repos.users, services.auth, services.spaces, services.audit);
  const spaceCtl = new SpaceController(services.spaces);
  const aiCtl = new AiController(services.ai, services.spaces, services.audit);
  const noteCtl = new NotificationController(services.notifications);
  const feedLimit = limit(new RateLimiter(60, 60_000));

  // limites de uso
  const general = limit(new RateLimiter(600, 60_000));
  const authLimit = limit(new RateLimiter(20, 60_000), 'Muitas tentativas. Aguarde um minuto.');
  const aiLimit = limit(new RateLimiter(env.aiHourlyLimit, 3_600_000), 'Limite de leituras por IA nesta hora atingido.');
  r.use(general);

  r.get('/health', (_req, res) =>
    res.json({
      ok: true, ai: services.ai.configured, signup: env.allowSignup, oauth: services.oauth.publicConfig, version: '2.0.0',
      domains: env.allowedEmailDomains, approval: env.requireApproval,
    }),
  );

  // autenticação
  r.post('/auth/register', authLimit, json(), h(authCtl.register));
  r.post('/auth/login', authLimit, json(), h(authCtl.login));
  r.post('/auth/oauth', authLimit, json(), h(authCtl.oauthLogin));
  r.post('/auth/logout', h(authCtl.logout));
  r.get('/auth/me', auth, h(authCtl.me));
  r.post('/auth/logout-all', auth, h(authCtl.logoutAll));
  r.post('/auth/password', auth, authLimit, json(), h(authCtl.changePassword));
  r.post('/auth/terms', auth, h(authCtl.acceptTerms));
  r.get('/me/export', auth, h(authCtl.exportData));

  // usuários
  r.get('/directory', auth, h(userCtl.directory));
  r.get('/users', auth, requireRole('admin'), h(userCtl.list));
  r.patch('/users/:id', auth, requireRole('admin'), json(), h(userCtl.update));
  r.post('/users/:id/approve', auth, requireRole('admin'), h(userCtl.approve));
  r.post('/users/:id/reset-password', auth, requireRole('admin'), json(), h(userCtl.resetPassword));
  r.post('/users/:id/transfer', auth, requireRole('admin'), json(), h(userCtl.transfer));
  r.get('/audit', auth, requireRole('admin'), h(userCtl.auditLog));

  // espaços (pessoal e pastas compartilhadas)
  r.get('/spaces', auth, h(spaceCtl.list));
  r.post('/spaces/share', auth, json(), h(spaceCtl.share));
  r.put('/spaces/:id', auth, json('20mb'), h(spaceCtl.save));
  r.patch('/spaces/:id', auth, json(), h(spaceCtl.rename));
  r.delete('/spaces/:id', auth, h(spaceCtl.remove));
  r.get('/spaces/:id/members', auth, h(spaceCtl.members));
  r.post('/spaces/:id/members', auth, json(), h(spaceCtl.addMember));
  r.patch('/spaces/:id/members/:userId', auth, json(), h(spaceCtl.updateMember));
  r.delete('/spaces/:id/members/:userId', auth, h(spaceCtl.removeMember));

  // arquivos originais (criptografados)
  const raw = express.raw({ type: () => true, limit: `${env.maxUploadMb}mb` });
  r.put('/spaces/:id/documents/:docId/file', auth, raw, h(spaceCtl.upload));
  r.get('/documents/:docId/file', auth, h(spaceCtl.download));

  // inteligência artificial
  r.post('/documents/:docId/extract', auth, aiLimit, json('2mb'), h(aiCtl.extract));
  r.post('/ai/object', auth, aiLimit, json(), h(aiCtl.shortObject));
  r.post('/ai/test', auth, requireRole('admin'), h(aiCtl.test));

  // avisos de vencimento
  r.get('/notifications', auth, h(noteCtl.get));
  r.put('/notifications', auth, json(), h(noteCtl.save));
  r.post('/notifications/test', auth, authLimit, h(noteCtl.test));
  r.post('/notifications/calendar', auth, h(noteCtl.rotateCalendar));
  r.delete('/notifications/calendar', auth, h(noteCtl.disableCalendar));
  r.get('/agenda/:token.ics', feedLimit, h(noteCtl.feed));
  r.get('/indices', auth, h(async (_req, res) => res.json(await services.indices.current())));

  // relatórios
  r.get('/reports/summary', auth, h(spaceCtl.summary));

  return r;
}
