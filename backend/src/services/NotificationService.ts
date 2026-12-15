import crypto from 'node:crypto';
import type BetterSqlite3 from 'better-sqlite3';
import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../config/env.js';
import type { AuthUser, SpaceData } from '../models/index.js';
import type { UserRepository } from '../repositories/UserRepository.js';
import type { DataCipher } from '../utils/crypto.js';
import { HttpError } from '../utils/HttpError.js';
import type { AuditService } from './AuditService.js';
import type { SpaceService } from './SpaceService.js';

export interface NotificationPrefs {
  email: boolean;
  frequency: 'daily' | 'weekly';
  days: number;
  webhook: string | null;
}

/** Um contrato (ou linha de planilha) com data de término. */
export interface DueItem {
  uid: string;
  name: string;
  party: string | null;
  space: string;
  end: string; // AAAA-MM-DD
  days: number;
  value: string | null;
  source: 'contrato' | 'planilha';
  /** vencimento do contrato, prazo de aviso prévio ou validade de documento do fornecedor */
  kind?: 'fim' | 'aviso' | 'documento';
}

/** Teams (Workflows ou conector antigo) e Slack. Outros endereços são recusados (evita SSRF). */
const WEBHOOK_HOSTS = [/^hooks\.slack\.com$/, /\.webhook\.office\.com$/, /\.logic\.azure\.com$/, /\.powerplatform\.com$/, /\.powerautomate\.com$/];

export function isAllowedWebhook(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password && WEBHOOK_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysFrom = (end: string, today: string) => Math.round((Date.parse(end + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 864e5);

/** Datas da planilha: AAAA-MM-DD, dd/mm/aaaa, dd/mm/aa ou número de série do Excel. */
export function parseDate(v: unknown): string | null {
  const s = String(v ?? '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  if (/^\d{5}(\.\d+)?$/.test(s)) return iso(new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 864e5));
  return null;
}

const digits = (v: unknown) => String(v ?? '').replace(/\D/g, '');
const norm = (v: unknown) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** Mesma chave de linha usada no site (sheets/gestao.js): nº do contrato, ou CNPJ + fornecedor, ou nº da linha. */
function rowKey(sh: any, r: unknown[], i: number): string {
  const m = sh.map ?? {}, get = (k: string) => (m[k] >= 0 ? r[m[k]] : '');
  const n = norm(get('numero')); if (n) return 'n:' + n;
  const c = digits(get('cnpj')), f = norm(get('fornecedor')); if (c || f) return 'c:' + c + '|' + f;
  return 'l:' + ((sh.lines ?? [])[i] ?? i);
}
const CLOSED = /encerr|distrat|rescin|cancelad|finalizad|inativ/i;

/** Texto de iCalendar: escapa e quebra linhas longas (RFC 5545). */
function icsText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}
function fold(line: string): string {
  const out: string[] = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > 73) { out.push(cur); cur = ' ' + ch; } else cur += ch;
  }
  out.push(cur);
  return out.join('\r\n');
}
/** "vence em 5 dia(s)", "prazo de aviso em 5 dia(s)"… conforme o tipo. */
function whenTxt(x: DueItem): string {
  const what = x.kind === 'aviso' ? 'prazo de aviso' : x.kind === 'documento' ? 'documento' : '';
  if (x.days < 0) return `${what ? what + ' ' : ''}venceu há ${-x.days} dia(s)`;
  if (x.days === 0) return `${what ? what + ' ' : ''}vence hoje`;
  return `${what ? what + ' ' : ''}vence em ${x.days} dia(s)`;
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/**
 * Avisos de vencimento.
 * - Agenda (.ics) que o Google Agenda, Outlook e Apple assinam e atualizam sozinhos.
 * - Resumo por e-mail (SMTP) e por Teams/Slack (webhook), diário ou semanal.
 * Lê só os espaços que a pessoa pode ver, pela mesma regra de acesso do resto da API.
 */
export class NotificationService {
  private transport: Transporter | null;

  constructor(
    private readonly db: BetterSqlite3.Database,
    private readonly users: UserRepository,
    private readonly spaces: SpaceService,
    private readonly cipher: DataCipher,
    private readonly audit: AuditService,
    transport?: Transporter | null,
  ) {
    this.transport = transport !== undefined ? transport
      : env.smtpHost ? nodemailer.createTransport({ host: env.smtpHost, port: env.smtpPort, secure: env.smtpPort === 465, auth: env.smtpUser ? { user: env.smtpUser, pass: env.smtpPass } : undefined })
      : null;
  }

  get mailConfigured(): boolean { return !!this.transport; }

  // ── preferências ────────────────────────────────────────
  private row(userId: number): any {
    return this.db.prepare('SELECT * FROM notification_prefs WHERE user_id = ?').get(userId);
  }
  private ensure(userId: number): void {
    this.db.prepare('INSERT OR IGNORE INTO notification_prefs (user_id) VALUES (?)').run(userId);
  }

  prefs(user: AuthUser) {
    const r = this.row(user.id);
    const webhook = r?.webhook_enc ? this.cipher.decryptText(r.webhook_enc, `webhook:${user.id}`) : null;
    const token = r?.calendar_enc ? this.cipher.decryptText(r.calendar_enc, `calendar:${user.id}`) : null;
    return {
      email: !!r?.email,
      frequency: (r?.frequency ?? 'weekly') as 'daily' | 'weekly',
      days: r?.days ?? 30,
      webhook: webhook ? new URL(webhook).hostname : null,
      calendarToken: token,
      mailConfigured: this.mailConfigured,
      to: user.email,
    };
  }

  save(user: AuthUser, input: { email?: boolean; frequency?: 'daily' | 'weekly'; days?: number; webhook?: string | null }, ip?: string) {
    if (input.webhook && !isAllowedWebhook(input.webhook)) {
      throw HttpError.badRequest('Use o endereço de webhook do Microsoft Teams (Workflows) ou do Slack, começando com https://.');
    }
    this.ensure(user.id);
    const sets: string[] = [], vals: unknown[] = [];
    if (input.email !== undefined) { sets.push('email = ?'); vals.push(input.email ? 1 : 0); }
    if (input.frequency) { sets.push('frequency = ?'); vals.push(input.frequency); }
    if (input.days !== undefined) { sets.push('days = ?'); vals.push(input.days); }
    if (input.webhook !== undefined) { sets.push('webhook_enc = ?'); vals.push(input.webhook ? this.cipher.encryptText(input.webhook, `webhook:${user.id}`) : null); }
    if (sets.length) this.db.prepare(`UPDATE notification_prefs SET ${sets.join(', ')}, updated_at = datetime('now') WHERE user_id = ?`).run(...vals, user.id);
    this.audit.record(user.orgId, user.id, 'notifications.update', { email: input.email, frequency: input.frequency, days: input.days, webhook: input.webhook === undefined ? undefined : !!input.webhook }, ip);
    return this.prefs(user);
  }

  /** Cria (ou troca) o endereço secreto da agenda. O anterior para de funcionar. */
  rotateCalendar(user: AuthUser, ip?: string): string {
    this.ensure(user.id);
    const token = crypto.randomBytes(24).toString('base64url');
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    this.db.prepare('UPDATE notification_prefs SET calendar_hash = ?, calendar_enc = ? WHERE user_id = ?')
      .run(hash, this.cipher.encryptText(token, `calendar:${user.id}`), user.id);
    this.audit.record(user.orgId, user.id, 'calendar.rotate', null, ip);
    return token;
  }

  disableCalendar(user: AuthUser, ip?: string): void {
    this.db.prepare('UPDATE notification_prefs SET calendar_hash = NULL, calendar_enc = NULL WHERE user_id = ?').run(user.id);
    this.audit.record(user.orgId, user.id, 'calendar.disable', null, ip);
  }

  /** Dono do token da agenda, se o token valer e a conta estiver ativa. */
  calendarOwner(token: string): AuthUser | null {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    const r: any = this.db.prepare('SELECT user_id FROM notification_prefs WHERE calendar_hash = ?').get(hash);
    const u = r && this.users.findById(r.user_id);
    if (!u || !u.active || u.pending) return null;
    return { id: u.id, orgId: u.orgId, role: u.role, email: u.email, name: u.name };
  }

  // ── o que vence ─────────────────────────────────────────
  /** Contratos e linhas de planilha com término, de todos os espaços que a pessoa vê. */
  items(user: AuthUser, today = iso(new Date())): DueItem[] {
    const out: DueItem[] = [];
    for (const s of this.spaces.list(user)) {
      const spaceName = s.name ?? 'Meu espaço';
      const data: SpaceData = s.data;
      const docs = Object.values(data.files ?? {}).flat();
      const ended = new Set(docs.filter((d: any) => d.contractType === 'Distrato' && d.parentId).map((d: any) => d.parentId));
      const cnpjs = new Set<string>();
      for (const d of docs as any[]) {
        if (d.contractType && d.contractType !== 'Principal') continue;
        (d.cnpj ?? []).map(digits).filter((x: string) => x.length >= 11).forEach((x: string) => cnpjs.add(x));
        // término efetivo: o maior entre o contrato e seus aditivos
        const ends = [d, ...docs.filter((x: any) => x.parentId === d.id && x.contractType === 'Aditivo')].map((x: any) => parseDate(x.endDate)).filter(Boolean) as string[];
        const end = ends.sort().pop();
        if (!end || ended.has(d.id)) continue;
        if (Number(d.noticeDays) > 0) { const by = iso(new Date(Date.parse(end + 'T00:00:00Z') - Number(d.noticeDays) * 864e5));
          out.push({ uid: `aviso-${s.id}-${d.id}`, name: `Avisar até aqui se não for renovar: ${d.name ?? 'Contrato'}`, party: (d.parties ?? []).filter((p: string) => p && p !== '—').slice(-1)[0] ?? null, space: spaceName, end: by, days: daysFrom(by, today), value: null, source: 'contrato', kind: 'aviso' }); }
        out.push({ uid: `doc-${s.id}-${d.id}`, name: String(d.name ?? 'Contrato'), party: (d.parties ?? []).filter((p: string) => p && p !== '—').slice(-1)[0] ?? null,
          space: spaceName, end, days: daysFrom(end, today), value: d.value && d.value !== '—' ? String(d.value) : null, source: 'contrato' });
      }
      for (const list of Object.values(data.sheets ?? {})) {
        for (const sh of list as any[]) {
          const m = sh.map ?? {};
          if (!(m.fim >= 0)) continue;
          (sh.rows ?? []).forEach((r: unknown[], i: number) => {
            const end = parseDate(r[m.fim]);
            if (!end) return;
            if (m.status >= 0 && CLOSED.test(String(r[m.status] ?? ''))) return;
            const cnpj = m.cnpj >= 0 ? digits(r[m.cnpj]) : '';
            if (cnpj.length >= 11 && cnpjs.has(cnpj)) return; // já entra pelo contrato
            const pick = (k: string) => (m[k] >= 0 ? String(r[m[k]] ?? '').trim() : '');
            const meta = Object.values(sh.renew ?? {}).length ? (sh.renew ?? {})[rowKey(sh, r, i)] : undefined;
            const notice = Number(meta?.notice ?? (m.aviso >= 0 ? String(r[m.aviso] ?? '').replace(/\D/g, '') : 0)) || 0;
            if (notice > 0) { const by = iso(new Date(Date.parse(end + 'T00:00:00Z') - notice * 864e5)); out.push({ uid: `aviso-row-${s.id}-${sh.id}-${i}`, name: `Avisar até aqui se não for renovar: ${pick('numero') || pick('fornecedor') || 'contrato da planilha'}`, party: pick('fornecedor') || null, space: `${spaceName} · planilha ${sh.name}`, end: by, days: daysFrom(by, today), value: null, source: 'planilha', kind: 'aviso' }); }
            out.push({ uid: `row-${s.id}-${sh.id}-${i}`, name: pick('numero') ? `${pick('numero')} · ${pick('objeto') || pick('fornecedor')}` : pick('objeto') || pick('fornecedor') || 'Contrato da planilha',
              party: pick('fornecedor') || null, space: `${spaceName} · planilha ${sh.name}`, end, days: daysFrom(end, today), value: pick('valor') || null, source: 'planilha' });
          });
        }
      }
      for (const byCnpj of Object.values(data.vendors ?? {})) for (const [cnpj, v] of Object.entries(byCnpj)) for (const doc of v.docs ?? []) {
        const valid = parseDate(doc.valid); if (!valid) continue;
        out.push({ uid: `vd-${s.id}-${cnpj}-${doc.id}`, name: `${doc.type} de ${v.name || 'fornecedor ' + cnpj}`, party: v.name ?? null, space: spaceName, end: valid, days: daysFrom(valid, today), value: null, source: 'contrato', kind: 'documento' });
      }
    }
    return out.sort((a, b) => a.end.localeCompare(b.end));
  }

  // ── agenda (.ics) ───────────────────────────────────────
  ics(user: AuthUser): string {
    const days = this.prefs(user).days;
    const today = iso(new Date());
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Autec//Vencimentos//PT-BR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      `X-WR-CALNAME:${icsText(`${env.orgName} · Vencimentos de contratos`)}`, 'X-WR-TIMEZONE:America/Sao_Paulo', 'REFRESH-INTERVAL;VALUE=DURATION:PT12H', 'X-PUBLISHED-TTL:PT12H'];
    for (const it of this.items(user, today)) {
      if (it.days < -60) continue; // vencidos há muito tempo não poluem a agenda
      const d = it.end.replace(/-/g, '');
      const next = iso(new Date(Date.parse(it.end + 'T00:00:00Z') + 864e5)).replace(/-/g, '');
      const desc = [`Término da vigência: ${it.end.split('-').reverse().join('/')}`, it.party && `Fornecedor: ${it.party}`, it.value && `Valor: ${it.value}`, `Espaço: ${it.space}`, `Origem: ${it.source}`].filter(Boolean).join('\n');
      lines.push('BEGIN:VEVENT', `UID:${it.uid}@autec`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${next}`,
        `SUMMARY:${icsText(it.kind && it.kind !== 'fim' ? it.name : `Vence: ${it.name}`)}`, `DESCRIPTION:${icsText(desc)}`, 'TRANSP:TRANSPARENT',
        'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(`Vence em ${days} dias: ${it.name}`)}`, `TRIGGER:-P${days}D`, 'END:VALARM',
        'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(`Vence em 7 dias: ${it.name}`)}`, 'TRIGGER:-P7D', 'END:VALARM',
        'END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.map(fold).join('\r\n') + '\r\n';
  }

  // ── resumo (e-mail e Teams/Slack) ───────────────────────
  digest(user: AuthUser, days: number) {
    const all = this.items(user);
    const late = all.filter((x) => x.days < 0 && x.days >= -60);
    const soon = all.filter((x) => x.days >= 0 && x.days <= days);
    return { late, soon };
  }

  private textOf(late: DueItem[], soon: DueItem[], days: number): string {
    const fmt = (x: DueItem) => `• ${x.name}${x.party ? ` (${x.party})` : ''} — ${whenTxt(x)}, ${x.end.split('-').reverse().join('/')} — ${x.space}`;
    const parts = [`${env.orgName}: resumo de vencimentos`];
    if (soon.length) parts.push('', `Vencem nos próximos ${days} dias (${soon.length}):`, ...soon.slice(0, 40).map(fmt));
    if (late.length) parts.push('', `Vencidos sem renovação ou distrato (${late.length}):`, ...late.slice(0, 40).map(fmt));
    return parts.join('\n');
  }

  private htmlOf(late: DueItem[], soon: DueItem[], days: number): string {
    const row = (x: DueItem) => `<tr><td style="padding:8px 10px;border-top:1px solid #E6EAF0"><strong>${esc(x.name)}</strong><br><span style="color:#5B6B80">${esc([x.party, x.space].filter(Boolean).join(' · '))}</span></td>
      <td style="padding:8px 10px;border-top:1px solid #E6EAF0;white-space:nowrap;color:${x.days < 0 ? '#B3261E' : '#9A6400'}">${esc(whenTxt(x).replace(/^./, (c) => c.toUpperCase()))}<br><span style="color:#5B6B80">${x.end.split('-').reverse().join('/')}</span></td></tr>`;
    const table = (title: string, list: DueItem[]) => list.length ? `<h3 style="font:600 14px Arial;color:#0F1B2D;margin:22px 0 6px">${esc(title)}</h3><table style="width:100%;border-collapse:collapse;font:13px Arial;color:#0F1B2D">${list.slice(0, 40).map(row).join('')}</table>${list.length > 40 ? `<p style="font:12px Arial;color:#5B6B80">E mais ${list.length - 40}.</p>` : ''}` : '';
    return `<div style="max-width:640px;margin:0 auto;padding:24px;font:14px Arial;color:#0F1B2D">
      <div style="font:700 18px Georgia;color:#0B2A4A">${esc(env.orgName)}</div>
      <p style="color:#5B6B80;margin:4px 0 0">Resumo de vencimentos de contratos</p>
      ${table(`Vencem nos próximos ${days} dias (${soon.length})`, soon)}
      ${table(`Vencidos sem renovação ou distrato (${late.length})`, late)}
      <p style="font:12px Arial;color:#8792A2;margin-top:28px">Você recebe este aviso porque ativou os avisos de vencimento no ${esc(env.orgName)}. Para parar, desative em Avisos de vencimento.</p></div>`;
  }

  /** Envia o resumo agora. Devolve o que foi enviado. Sem vencimentos, não envia nada. */
  async send(user: AuthUser, opts: { force?: boolean } = {}): Promise<{ email: boolean; webhook: boolean; items: number }> {
    const r = this.row(user.id);
    const days = r?.days ?? 30;
    const { late, soon } = this.digest(user, days);
    const items = late.length + soon.length;
    const res = { email: false, webhook: false, items };
    if (!items && !opts.force) return res;
    const subject = items ? `${env.orgName}: ${soon.length} contrato(s) vencendo, ${late.length} vencido(s)` : `${env.orgName}: nenhum contrato vencendo`;
    const text = items ? this.textOf(late, soon, days) : `${env.orgName}: nenhum contrato vence nos próximos ${days} dias.`;
    if (r?.email && this.transport) {
      await this.transport.sendMail({ from: env.mailFrom || env.smtpUser, to: user.email, subject, text, html: items ? this.htmlOf(late, soon, days) : undefined });
      res.email = true;
    }
    const hook = r?.webhook_enc ? this.cipher.decryptText(r.webhook_enc, `webhook:${user.id}`) : null;
    if (hook && isAllowedWebhook(hook)) {
      const slack = new URL(hook).hostname === 'hooks.slack.com';
      const body = slack ? { text: `*${subject}*\n${text}` }
        : { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: { type: 'AdaptiveCard', version: '1.4', $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
            body: [{ type: 'TextBlock', text: subject, weight: 'Bolder', size: 'Medium', wrap: true }, { type: 'TextBlock', text: text.split('\n').slice(1).join('\n\n') || text, wrap: true }] } }] };
      const resp = await fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10_000) });
      if (!resp.ok) throw HttpError.badRequest(`O ${slack ? 'Slack' : 'Teams'} recusou o aviso (${resp.status}). Confira o endereço do webhook.`);
      res.webhook = true;
    }
    this.audit.record(user.orgId, user.id, 'notifications.send', { email: res.email, webhook: res.webhook, items });
    return res;
  }

  /** Rodada agendada: manda o resumo a quem pediu, uma vez por dia (ou às segundas, no semanal). */
  async runDue(now = new Date()): Promise<number> {
    const today = iso(now);
    const monday = now.getDay() === 1;
    const rows: any[] = this.db.prepare(`SELECT user_id, frequency, last_digest FROM notification_prefs WHERE (email = 1 OR webhook_enc IS NOT NULL) AND (last_digest IS NULL OR last_digest < ?)`).all(today);
    let sent = 0;
    for (const r of rows) {
      if (r.frequency === 'weekly' && !monday) continue;
      const u = this.users.findById(r.user_id);
      if (!u || !u.active || u.pending) continue;
      try {
        const res = await this.send({ id: u.id, orgId: u.orgId, role: u.role, email: u.email, name: u.name });
        if (res.email || res.webhook) sent++;
      } catch (e) {
        console.error('[avisos] falha ao enviar para o usuário', u.id, (e as Error).message);
      }
      this.db.prepare('UPDATE notification_prefs SET last_digest = ? WHERE user_id = ?').run(today, r.user_id);
    }
    return sent;
  }
}
