import type { Request, Response } from 'express';
import { SpaceService } from '../services/SpaceService.js';
import { HttpError } from '../utils/HttpError.js';
import { addMemberSchema, renameSpaceSchema, shareFolderSchema, spaceSaveSchema, updateMemberSchema } from './schemas.js';

const idParam = (req: Request, name = 'id') => {
  const n = Number(req.params[name]);
  if (!Number.isInteger(n) || n <= 0) throw HttpError.badRequest('Identificador inválido');
  return n;
};

/** Espaços (pessoal e compartilhados), membros e arquivos. */
export class SpaceController {
  constructor(private readonly spaces: SpaceService) {}

  list = (req: Request, res: Response) => res.json({ spaces: this.spaces.list(req.user!) });

  save = (req: Request, res: Response) => {
    res.json(this.spaces.save(req.user!, idParam(req), spaceSaveSchema.parse(req.body) as any, req.ip));
  };

  share = (req: Request, res: Response) => {
    const b = shareFolderSchema.parse(req.body);
    res.status(201).json(this.spaces.shareFolder(req.user!, b.fromSpaceId, b.folderId, b.rev, req.ip));
  };

  rename = (req: Request, res: Response) => {
    this.spaces.rename(req.user!, idParam(req), renameSpaceSchema.parse(req.body).name, req.ip);
    res.status(204).end();
  };

  remove = (req: Request, res: Response) => {
    this.spaces.deleteSpace(req.user!, idParam(req), req.ip);
    res.status(204).end();
  };

  members = (req: Request, res: Response) => res.json({ members: this.spaces.members(req.user!, idParam(req)) });

  addMember = (req: Request, res: Response) => {
    const b = addMemberSchema.parse(req.body);
    res.status(201).json({ members: this.spaces.addMember(req.user!, idParam(req), b.email, b.role, req.ip) });
  };

  updateMember = (req: Request, res: Response) => {
    const b = updateMemberSchema.parse(req.body);
    res.json({ members: this.spaces.updateMember(req.user!, idParam(req), idParam(req, 'userId'), b.role, req.ip) });
  };

  removeMember = (req: Request, res: Response) => {
    this.spaces.removeMember(req.user!, idParam(req), idParam(req, 'userId'), req.ip);
    res.status(204).end();
  };

  upload = (req: Request, res: Response) => {
    const raw = req.header('x-file-name');
    let name: string | null = null;
    try { name = raw ? decodeURIComponent(raw).replace(/[\r\n"]/g, '').slice(0, 255) : null; } catch { name = null; }
    const meta = this.spaces.uploadFile(req.user!, idParam(req), String(req.params.docId), req.body as Buffer, name, req.ip);
    res.status(201).json({ documentId: meta.documentId, size: meta.size, mime: meta.mime });
  };

  download = (req: Request, res: Response) => {
    const { meta, body, name } = this.spaces.readFile(req.user!, String(req.params.docId), req.ip);
    res.setHeader('Content-Type', meta.mime);
    res.setHeader('Content-Length', String(body.length));
    res.setHeader('Cache-Control', 'private, no-store');
    // o arquivo nunca é executado como página
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    if (name) res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(name)}`);
    res.end(body);
  };

  summary = (req: Request, res: Response) => res.json(this.spaces.summary(req.user!));
}
