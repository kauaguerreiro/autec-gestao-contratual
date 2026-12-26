import { z } from 'zod';

/** Validação das entradas da API (mensagens em português). */
const email = z.string().trim().toLowerCase().email('E-mail inválido').max(200);

export const registerSchema = z.object({
  name: z.string().trim().min(2, 'Informe seu nome completo').max(120),
  email,
  password: z.string().min(10, 'Use pelo menos 10 caracteres').max(200),
  acceptTerms: z.boolean().optional().default(false),
});

export const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Informe sua senha').max(200),
});

export const oauthSchema = z.object({
  provider: z.enum(['google', 'microsoft']),
  idToken: z.string().min(20).max(8000),
});

export const changePasswordSchema = z.object({
  current: z.string().min(1).max(200),
  next: z.string().min(10, 'Use pelo menos 10 caracteres').max(200),
});

export const resetPasswordSchema = z.object({ password: z.string().min(10, 'Use pelo menos 10 caracteres').max(200) });

export const updateUserSchema = z.object({
  role: z.enum(['admin', 'user']).optional(),
  active: z.boolean().optional(),
  name: z.string().trim().min(2).max(120).optional(),
}).strict();

export const transferSchema = z.object({ toUserId: z.number().int().positive() });

const folderNode: z.ZodType<any> = z.lazy(() =>
  z.object({
    id: z.string().min(1).max(120),
    name: z.string().min(1).max(200),
    icon: z.string().max(40).optional(),
    createdAt: z.string().max(40).optional(),
    children: z.array(folderNode).max(2000).default([]),
  }).passthrough(),
);

/** Planilha de controle importada pelo usuário e ligada a uma pasta. */
const sheetSchema = z.object({
  id: z.string().regex(/^[\w.-]{1,80}$/),
  name: z.string().max(200),
  cols: z.array(z.string().max(200)).max(60),
  rows: z.array(z.array(z.string().max(1000)).max(60)).max(5000),
  map: z.record(z.string(), z.number().int().min(-1).max(59)).default({}),
  lines: z.array(z.number().int().min(0)).max(5000).optional(),
  sheetName: z.string().max(200).optional(),
  importedAt: z.string().max(40).optional(),
  updatedAt: z.string().max(40).optional(),
  /** Por linha (chave da linha): acompanhamento da renovação, aviso prévio e reajuste informados no Autec. */
  renew: z.record(z.string(), z.object({ status: z.string().max(20).optional(), owner: z.string().max(120).optional(), note: z.string().max(500).optional(), at: z.string().max(40).optional(),
    notice: z.number().int().min(0).max(3650).optional(), index: z.string().max(20).optional(), pct: z.number().min(0).max(1000).optional() })).optional(),
  /** Por linha: contrato a pagar ('out') ou a receber ('in'), quando difere da regra do espaço. */
  flows: z.record(z.string(), z.enum(['in', 'out'])).optional(),
  /** Conferência de notas, por linha e mês: o que a pessoa decidiu sobre cada caso. */
  caca: z.record(z.string(), z.object({ s: z.enum(['cob', 'rec', 'ok']), v: z.number(), at: z.string().max(40).optional() })).optional(),
  /** O que mudou na última atualização da planilha. */
  lastChange: z.object({
    at: z.string().max(40),
    added: z.array(z.string().max(300)).max(1000),
    removed: z.array(z.string().max(300)).max(1000),
    changed: z.array(z.object({ key: z.string().max(300), field: z.string().max(200), from: z.string().max(1000), to: z.string().max(1000) })).max(2000),
  }).optional(),
  /** Arquivo de origem no OneDrive/SharePoint, para sincronizar sem importar de novo. */
  source: z.object({ kind: z.literal('graph'), url: z.string().url().max(2000), syncedAt: z.string().max(40).optional() }).optional(),
});

const vendorSchema = z.object({
  name: z.string().max(300).optional(),
  docs: z.array(z.object({ id: z.string().max(80), type: z.string().max(120), valid: z.string().max(40).optional(), note: z.string().max(500).optional() })).max(100),
  /** Notas fiscais lidas do XML (só estes campos; o arquivo não é guardado). `c` = contrato escolhido pela pessoa. */
  notas: z.array(z.object({ id: z.string().max(80), n: z.string().max(40), dt: z.string().max(10), comp: z.string().max(7).optional(), v: z.number().nonnegative(), c: z.string().max(400).optional() })).max(5000).optional(),
});

export const spaceSaveSchema = z.object({
  rev: z.number().int().nonnegative(),
  folders: z.array(folderNode).max(5000),
  files: z.record(z.string(), z.array(z.object({ id: z.string().regex(/^[\w.-]{1,120}$/), name: z.string().max(500) }).passthrough()).max(20000)),
  alerts: z.record(z.string(), z.number()).default({}),
  sheets: z.record(z.string(), z.array(sheetSchema).max(50)).default({}),
  vendors: z.record(z.string(), z.record(z.string(), vendorSchema)).default({}),
});

export const shareFolderSchema = z.object({
  fromSpaceId: z.number().int().positive(),
  folderId: z.string().min(1).max(120),
  rev: z.number().int().nonnegative(),
});

export const renameSpaceSchema = z.object({ name: z.string().trim().min(1).max(200) });
export const addMemberSchema = z.object({ email, role: z.enum(['editor', 'viewer']) });
export const updateMemberSchema = z.object({ role: z.enum(['editor', 'viewer']) });

export const extractSchema = z.object({ text: z.string().max(400_000).optional() });
export const objectSchema = z.object({ text: z.string().min(1).max(4000) });
