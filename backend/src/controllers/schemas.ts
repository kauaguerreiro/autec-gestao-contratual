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
  map: z.record(z.number().int().min(-1).max(59)).default({}),
  lines: z.array(z.number().int().min(0)).max(5000).optional(),
  sheetName: z.string().max(200).optional(),
  importedAt: z.string().max(40).optional(),
  updatedAt: z.string().max(40).optional(),
});

export const spaceSaveSchema = z.object({
  rev: z.number().int().nonnegative(),
  folders: z.array(folderNode).max(5000),
  files: z.record(z.array(z.object({ id: z.string().regex(/^[\w.-]{1,120}$/), name: z.string().max(500) }).passthrough()).max(20000)),
  alerts: z.record(z.number()).default({}),
  sheets: z.record(z.array(sheetSchema).max(50)).default({}),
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
