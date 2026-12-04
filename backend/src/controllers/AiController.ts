import type { Request, Response } from 'express';
import { AiService } from '../services/AiService.js';
import { AuditService } from '../services/AuditService.js';
import { SpaceService } from '../services/SpaceService.js';
import { HttpError } from '../utils/HttpError.js';
import { extractSchema, objectSchema } from './schemas.js';

/**
 * Leitura por IA. Não existe mais um "repasse" genérico para a Anthropic:
 * só é possível ler um documento que a pessoa pode editar, com as instruções fixas do servidor.
 */
export class AiController {
  constructor(private readonly ai: AiService, private readonly spaces: SpaceService, private readonly audit: AuditService) {}

  extract = async (req: Request, res: Response) => {
    const docId = String(req.params.docId);
    const spaceId = this.spaces.documentAccess(req.user!, docId, 'edit');
    const { text } = extractSchema.parse(req.body ?? {});
    const file = this.spaces.readFile(req.user!, docId, req.ip);
    let out;
    if (file.meta.mime === 'application/pdf') out = await this.ai.extract({ pdf: file.body, fileName: file.name ?? docId });
    else {
      if (!text || text.trim().length < 80) throw HttpError.badRequest('Não foi possível ler o texto deste arquivo. Converta para PDF e envie novamente.');
      out = await this.ai.extract({ text, fileName: file.name ?? docId });
    }
    this.audit.record(req.user!.orgId, req.user!.id, 'ai.extract', { spaceId, documentId: docId, usage: out.usage }, req.ip);
    res.json({ text: out.text });
  };

  shortObject = async (req: Request, res: Response) => {
    const { text } = objectSchema.parse(req.body);
    const out = await this.ai.shortObject(text);
    this.audit.record(req.user!.orgId, req.user!.id, 'ai.object', { usage: out.usage }, req.ip);
    res.json({ text: out.text });
  };

  test = async (_req: Request, res: Response) => {
    await this.ai.test();
    res.json({ ok: true });
  };
}
