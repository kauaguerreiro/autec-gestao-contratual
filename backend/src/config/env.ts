import 'dotenv/config';
import path from 'node:path';

/** Lê variáveis de ambiente com valores padrão seguros para desenvolvimento. */
function str(name: string, fallback = ''): string {
  return (process.env[name] || fallback).trim();
}

export const env = {
  port: Number(str('PORT', '3000')),
  isProd: str('NODE_ENV') === 'production',
  corsOrigins: str('CORS_ORIGINS').split(',').map((s) => s.trim()).filter(Boolean),

  jwtSecret: str('JWT_SECRET', 'dev-secret-troque-em-producao'),
  jwtExpiresIn: str('JWT_EXPIRES_IN', '8h'),
  allowSignup: str('ALLOW_SIGNUP', 'true') !== 'false',
  /**
   * Domínios de e-mail aceitos no cadastro e no login social (ex.: "renapsi.org.br").
   * Vazio = qualquer domínio (use só em desenvolvimento).
   */
  allowedEmailDomains: str('ALLOWED_EMAIL_DOMAINS').toLowerCase().split(',').map((s) => s.trim().replace(/^@/, '')).filter(Boolean),
  /** Se ligado, contas criadas pelo cadastro esperam a aprovação de um administrador. Padrão: entram direto. */
  requireApproval: str('REQUIRE_APPROVAL', 'false') === 'true',
  /**
   * Chave mestra da criptografia dos contratos e arquivos (AES-256-GCM).
   * Texto longo e aleatório (ex.: openssl rand -base64 48). Guarde uma cópia segura:
   * sem ela os dados criptografados NÃO podem ser recuperados.
   */
  dataEncryptionKey: str('DATA_ENCRYPTION_KEY', 'dev-chave-de-criptografia-troque-em-producao'),
  /** Versão dos Termos de Uso e da Política de Privacidade aceitos no cadastro. */
  termsVersion: str('TERMS_VERSION', '2026-12'),
  /** Dias de retenção da trilha de auditoria (LGPD: guarde só o necessário). */
  auditRetentionDays: Number(str('AUDIT_RETENTION_DAYS', '1825')),
  /** Limite de leituras por IA por usuário a cada hora (protege contra abuso e custo). */
  aiHourlyLimit: Number(str('AI_HOURLY_LIMIT', '120')),
  /** Atrás de proxy (Render, Nginx): necessário para identificar o IP real nos limites de tentativas. */
  trustProxy: str('TRUST_PROXY', 'true') !== 'false',
  orgName: str('ORG_NAME', 'Autec'),

  databaseFile: path.resolve(str('DATABASE_FILE', './data/autec.db')),
  storageDir: path.resolve(str('STORAGE_DIR', './data/files')),
  maxUploadMb: Number(str('MAX_UPLOAD_MB', '25')),

  /** Login com Google: Client ID de um "OAuth client" do tipo Web (público, não é segredo). */
  googleClientId: str('GOOGLE_CLIENT_ID'),
  /** Login com Microsoft: Application (client) ID de um registro de app (SPA) no Microsoft Entra. */
  microsoftClientId: str('MICROSOFT_CLIENT_ID'),
  /** 'common' = contas corporativas e pessoais; 'organizations' = só corporativas; ou o ID do seu tenant. */
  microsoftTenant: str('MICROSOFT_TENANT', 'common'),

  anthropicApiKey: str('ANTHROPIC_API_KEY'),
  anthropicModel: str('ANTHROPIC_MODEL', 'claude-sonnet-4-6'),
  /** Endereço da API da Anthropic (troque só para testes ou proxy corporativo). */
  anthropicBaseUrl: str('ANTHROPIC_BASE_URL', 'https://api.anthropic.com').replace(/\/$/, ''),

  /** Avisos por e-mail (opcional). Sem SMTP_HOST, o e-mail fica desligado e a agenda e o Teams/Slack seguem funcionando. */
  smtpHost: str('SMTP_HOST'),
  smtpPort: Number(str('SMTP_PORT', '587')),
  smtpUser: str('SMTP_USER'),
  smtpPass: str('SMTP_PASS'),
  mailFrom: str('MAIL_FROM'),
  /** Endereço público do Autec, usado nos links de agenda (ex.: https://autec.renapsi.org.br). Vazio = o endereço da requisição. */
  publicUrl: str('PUBLIC_URL').replace(/\/$/, ''),

  /** Pasta do front-end servida pelo próprio back-end. */
  frontendDir: path.resolve(str('FRONTEND_DIR', '../frontend')),
};

if (env.isProd && (env.jwtSecret === 'dev-secret-troque-em-producao' || env.jwtSecret.length < 32)) {
  throw new Error('Defina JWT_SECRET (mínimo de 32 caracteres) no ambiente de produção.');
}
if (env.isProd && (env.dataEncryptionKey.startsWith('dev-') || env.dataEncryptionKey.length < 32)) {
  throw new Error('Defina DATA_ENCRYPTION_KEY (mínimo de 32 caracteres) no ambiente de produção.');
}
