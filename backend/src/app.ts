import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import helmet from 'helmet';
import { env } from './config/env.js';
import type { Container } from './container.js';
import { errorHandler, notFound } from './middlewares/errorHandler.js';
import { buildRoutes } from './routes/index.js';

/** Cria a aplicação Express: API em /api e o front-end estático na raiz. */
export function createApp(container: Container) {
  const app = express();
  app.disable('x-powered-by');
  // atrás do proxy do Render/Nginx: usa o IP real do visitante nos limites de tentativas e na auditoria
  if (env.trustProxy) app.set('trust proxy', 1);
  app.use(
    helmet({
      // o front-end usa scripts/estilos embutidos e carrega fontes e o pdf.js de CDNs
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdnjs.cloudflare.com', 'https://accounts.google.com', 'https://cdn.jsdelivr.net'],
          scriptSrcAttr: ["'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://accounts.google.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:'],
          frameAncestors: ["'none'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameSrc: ["'self'", 'blob:', 'https://accounts.google.com', 'https://login.microsoftonline.com'],
          workerSrc: ["'self'", 'blob:', 'https://cdnjs.cloudflare.com'],
          connectSrc: ["'self'", 'https://cdnjs.cloudflare.com', 'https://accounts.google.com', 'https://login.microsoftonline.com'],
          // em desenvolvimento (http://localhost) não força HTTPS
          upgradeInsecureRequests: env.isProd ? [] : null,
        },
      },
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'no-referrer' },
      strictTransportSecurity: env.isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
      // as janelas de login do Google/Microsoft precisam conversar com a página
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    }),
  );
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    next();
  });
  // respostas da API nunca ficam em cache (contêm dados de contratos)
  app.use('/api', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  if (env.corsOrigins.length) app.use('/api', cors({ origin: env.corsOrigins, credentials: true }));

  app.use('/api', buildRoutes(container));
  app.use('/api', notFound);

  if (fs.existsSync(env.frontendDir)) {
    // 'no-cache' = o navegador pode guardar, mas confere com o servidor (ETag) antes de usar,
    // para que ninguém fique com a versão antiga do site depois de uma atualização
    app.use(express.static(env.frontendDir, {
      extensions: ['html'],
      setHeaders: (res, file) => { if (/\.(html|js|css)$/i.test(file)) res.setHeader('Cache-Control', 'no-cache'); },
    }));
  }
  app.use(errorHandler);
  return app;
}
