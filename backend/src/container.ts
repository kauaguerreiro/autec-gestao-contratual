import { env } from './config/env.js';
import { Database } from './database/Database.js';
import { migrateLegacy } from './database/legacy.js';
import { AuditRepository } from './repositories/AuditRepository.js';
import { FileRepository } from './repositories/FileRepository.js';
import { OrganizationRepository } from './repositories/OrganizationRepository.js';
import { SpaceRepository } from './repositories/SpaceRepository.js';
import { UserRepository } from './repositories/UserRepository.js';
import { AiService } from './services/AiService.js';
import { AuditService } from './services/AuditService.js';
import { AuthService } from './services/AuthService.js';
import { FileStorageService } from './services/FileStorageService.js';
import { IndexService } from './services/IndexService.js';
import { NotificationService } from './services/NotificationService.js';
import { OAuthService } from './services/OAuthService.js';
import { SpaceService } from './services/SpaceService.js';
import { DataCipher } from './utils/crypto.js';

/**
 * Monta as dependências da aplicação (injeção de dependência manual).
 * Cada camada recebe apenas o que precisa: repositórios → serviços → controladores.
 */
export function buildContainer(opts: { databaseFile?: string; storageDir?: string; encryptionKey?: string; mailTransport?: ConstructorParameters<typeof NotificationService>[5] } = {}) {
  const database = Database.open(opts.databaseFile ?? env.databaseFile);
  database.migrate();
  const db = database.db;
  const cipher = new DataCipher(opts.encryptionKey ?? env.dataEncryptionKey);

  const repos = {
    orgs: new OrganizationRepository(db),
    users: new UserRepository(db),
    spaces: new SpaceRepository(db),
    files: new FileRepository(db),
    audit: new AuditRepository(db),
  };
  const audit = new AuditService(repos.audit);
  const files = new FileStorageService(repos.files, opts.storageDir ?? env.storageDir, cipher);
  const spaces = new SpaceService(repos.spaces, repos.users, files, cipher, audit);
  const services = {
    audit,
    files,
    spaces,
    auth: new AuthService(repos.users, repos.orgs, audit),
    ai: new AiService(),
    oauth: new OAuthService(),
    indices: new IndexService(),
    notifications: new NotificationService(db, repos.users, spaces, cipher, audit, opts.mailTransport),
  };
  migrateLegacy(db, { spaces: repos.spaces, users: repos.users, files, spaceService: spaces });
  audit.purge(env.auditRetentionDays);
  return { database, repos, services };
}

export type Container = ReturnType<typeof buildContainer>;
