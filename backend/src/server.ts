import { env } from './config/env.js';
import { buildContainer } from './container.js';
import { createApp } from './app.js';

const container = buildContainer();
const app = createApp(container);

// avisos de vencimento: confere a cada hora; cada pessoa recebe no máximo um resumo por dia, a partir das 7h
const notes = container.services.notifications;
setInterval(() => { if (new Date().getHours() >= 7) notes.runDue().catch((e) => console.error('[avisos]', e)); }, 60 * 60 * 1000).unref();

app.listen(env.port, () => {
  console.log(`\n  Autec rodando em http://localhost:${env.port}`);
  console.log(`  API:            http://localhost:${env.port}/api/health`);
  console.log(`  Banco de dados: ${env.databaseFile}`);
  console.log(`  IA:             ${container.services.ai.configured ? 'configurada' : 'NÃO configurada (defina ANTHROPIC_API_KEY no .env)'}\n`);
});
