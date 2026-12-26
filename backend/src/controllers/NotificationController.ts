import type { Request, Response } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { NotificationService } from '../services/NotificationService.js';

const feedUrl = (req: Request, token: string | null) => token ? `${env.publicUrl || `${req.protocol}://${req.get('host')}`}/api/agenda/${token}.ics` : null;
const view = (req: Request, p: ReturnType<NotificationService['prefs']>) => { const { calendarToken, ...rest } = p; return { ...rest, calendarUrl: feedUrl(req, calendarToken) }; };

const prefsSchema = z.object({
  email: z.boolean().optional(),
  frequency: z.enum(['daily', 'weekly']).optional(),
  days: z.number().int().min(1).max(365).optional(),
  webhook: z.string().trim().max(2000).nullable().optional(),
}).strict();

/** Avisos de vencimento: preferências, envio de teste e agenda assinável. */
export class NotificationController {
  constructor(private readonly notes: NotificationService) {}

  get = (req: Request, res: Response) => res.json(view(req, this.notes.prefs(req.user!)));

  save = (req: Request, res: Response) => {
    const b = prefsSchema.parse(req.body);
    res.json(view(req, this.notes.save(req.user!, { ...b, webhook: b.webhook === '' ? null : b.webhook }, req.ip)));
  };

  test = async (req: Request, res: Response) => res.json(await this.notes.send(req.user!, { force: true }));

  rotateCalendar = (req: Request, res: Response) => res.status(201).json({ calendarUrl: feedUrl(req, this.notes.rotateCalendar(req.user!, req.ip)) });

  disableCalendar = (req: Request, res: Response) => { this.notes.disableCalendar(req.user!, req.ip); res.status(204).end(); };

  /** Agenda assinável: sem login (o Google/Outlook não envia cookies); o token secreto é a chave. */
  feed = (req: Request, res: Response) => {
    const user = this.notes.calendarOwner(String(req.params.token ?? ''));
    if (!user) return res.status(404).type('text/plain').send('Agenda não encontrada');
    res.setHeader('Cache-Control', 'private, max-age=900');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.type('text/calendar; charset=utf-8').send(this.notes.ics(user));
  };
}
