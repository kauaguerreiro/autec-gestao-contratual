/** Tipos de domínio do Autec. */
export type Role = 'admin' | 'user';

export interface User {
  id: number;
  orgId: number;
  name: string;
  email: string;
  role: Role;
  initials: string;
  active: boolean;
  /** Conta criada pelo cadastro e ainda não aprovada por um administrador. */
  pending: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface UserWithHash extends User {
  passwordHash: string;
  tokenVersion: number;
}

/** Usuário autenticado presente em cada requisição. */
export interface AuthUser {
  id: number;
  orgId: number;
  role: Role;
  email: string;
  name?: string;
}

export type SpaceKind = 'personal' | 'shared';
export type SpaceRole = 'owner' | 'editor' | 'viewer';

export interface Space {
  id: number;
  orgId: number;
  kind: SpaceKind;
  ownerId: number;
  rev: number;
}

/** Conteúdo de um espaço (guardado criptografado). */
export interface SpaceData {
  folders: FolderNode[];
  files: Record<string, ContractDocument[]>;
  alerts: Record<string, number>;
}

export interface FolderNode {
  id: string;
  name: string;
  icon?: string;
  createdAt?: string;
  children: FolderNode[];
}

/**
 * Documento do contrato. O front-end envia o objeto completo; campos conhecidos
 * são tipados e o restante é preservado sem perda.
 */
export interface ContractDocument {
  id: string;
  name: string;
  type?: string;
  contractType?: 'Principal' | 'Aditivo' | 'Distrato' | string;
  startDate?: string;
  endDate?: string;
  value?: string;
  parentId?: string;
  processing?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

/** Formato do espaço de trabalho trocado com o front-end. */
export interface Workspace {
  rev: number;
  folders: FolderNode[];
  files: Record<string, ContractDocument[]>;
  alerts: Record<string, number>;
}

export interface StoredFile {
  documentId: string;
  spaceId: number;
  mime: string;
  size: number;
  nameEnc: string | null;
  storageKey: string;
  uploadedAt: string;
}
