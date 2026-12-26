/**
 * Testes de ponta a ponta da API (node:test), com foco em segurança:
 * isolamento entre usuários, compartilhamento com permissão, criptografia em repouso e sessões.
 * Rode com: npm test
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { buildContainer } from '../src/container.js';
import { createApp } from '../src/app.js';
import { Database } from '../src/database/Database.js';
import { env } from '../src/config/env.js';
import { OAuthService } from '../src/services/OAuthService.js';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'autec-test-'));
const dbFile = path.join(tmp, 'test.db');
const filesDir = path.join(tmp, 'files');
let base = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;
let signGoogle: (claims: Record<string, unknown>, aud?: string) => Promise<string>;
/** E-mails "enviados" pelos avisos de vencimento (transporte falso). */
const sentMail: any[] = [];

/** Cliente com "pote de cookies", como um navegador. */
class Client {
  cookie = '';
  async call(method: string, url: string, body?: unknown, opts: { csrf?: boolean; raw?: Buffer; bearer?: string } = {}) {
    const headers: Record<string, string> = {};
    if (this.cookie) headers.cookie = this.cookie;
    if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
    if (opts.csrf !== false && method !== 'GET') headers['x-autec-csrf'] = '1';
    if (opts.raw) headers['content-type'] = 'application/octet-stream';
    else if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + url, { method, headers, body: opts.raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
    const set = res.headers.get('set-cookie');
    if (set) {
      const m = /autec_session=([^;]*)/.exec(set);
      if (m) this.cookie = m[1] ? `autec_session=${m[1]}` : '';
      if (set.includes('autec_session=;')) this.cookie = '';
    }
    const buf = Buffer.from(await res.arrayBuffer());
    let json: any = null;
    try { json = buf.length ? JSON.parse(buf.toString()) : null; } catch { json = null; }
    return { status: res.status, json, buf, headers: res.headers, setCookie: set };
  }
  get token() { return this.cookie.replace('autec_session=', ''); }
}

const PDF = (t: string) => Buffer.from(`%PDF-1.4\n% ${t}\n%%EOF`);

before(async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
  env.googleClientId = 'test-client.apps.googleusercontent.com';
  env.allowedEmailDomains = ['renapsi.org.br'];
  env.requireApproval = true;
  signGoogle = (claims, aud = env.googleClientId) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer('https://accounts.google.com')
      .setAudience(aud).setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const container = buildContainer({ databaseFile: dbFile, storageDir: filesDir, encryptionKey: 'chave-de-teste-com-mais-de-32-caracteres!!', mailTransport: { sendMail: async (m: any) => { sentMail.push(m); return {}; } } as any });
  container.services.oauth = new OAuthService({ google: createLocalJWKSet({ keys: [jwk] }) });
  server = createApp(container).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

after(() => {
  server.close();
  Database.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('Autec API 2.0', () => {
  const admin = new Client(), ana = new Client(), bia = new Client(), outsider = new Client();
  let anaId = 0, biaId = 0, adminId = 0, anaSpace = 0, shared = 0;

  it('responde ao health check', async () => {
    const r = await admin.call('GET', '/health');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.domains, ['renapsi.org.br']);
  });

  it('primeiro cadastro vira administrador e a sessão vai só em cookie httpOnly', async () => {
    const r = await admin.call('POST', '/auth/register', { name: 'Kauã Admin', email: 'kaua@renapsi.org.br', password: 'SenhaForte123', acceptTerms: true });
    assert.equal(r.status, 201);
    assert.equal(r.json.user.role, 'admin');
    assert.ok(!('token' in r.json), 'o token não deve aparecer no corpo');
    assert.match(r.setCookie!, /HttpOnly/i);
    assert.match(r.setCookie!, /SameSite=Strict/i);
    adminId = r.json.user.id;
  });

  it('exige aceite dos termos, senha forte e e-mail corporativo', async () => {
    assert.equal((await outsider.call('POST', '/auth/register', { name: 'Ana', email: 'ana@renapsi.org.br', password: 'SenhaForte123' })).status, 400);
    assert.equal((await outsider.call('POST', '/auth/register', { name: 'Ana', email: 'ana@renapsi.org.br', password: 'somenteletras', acceptTerms: true })).status, 400);
    const ext = await outsider.call('POST', '/auth/register', { name: 'Fulano', email: 'fulano@gmail.com', password: 'SenhaForte123', acceptTerms: true });
    assert.equal(ext.status, 403);
  });

  it('novas contas aguardam aprovação do administrador', async () => {
    const r = await ana.call('POST', '/auth/register', { name: 'Ana Lima', email: 'ana@renapsi.org.br', password: 'SenhaForte123', acceptTerms: true });
    assert.equal(r.status, 202);
    assert.equal(r.json.pending, true);
    assert.equal(ana.cookie, '');
    anaId = r.json.user.id;
    assert.equal((await ana.call('POST', '/auth/login', { email: 'ana@renapsi.org.br', password: 'SenhaForte123' })).status, 403);
    assert.equal((await admin.call('POST', `/users/${anaId}/approve`)).status, 204);
    assert.equal((await ana.call('POST', '/auth/login', { email: 'ana@renapsi.org.br', password: 'SenhaForte123' })).status, 200);

    const b = await bia.call('POST', '/auth/register', { name: 'Bia Souza', email: 'bia@renapsi.org.br', password: 'SenhaForte123', acceptTerms: true });
    biaId = b.json.user.id;
    await admin.call('POST', `/users/${biaId}/approve`);
    assert.equal((await bia.call('POST', '/auth/login', { email: 'bia@renapsi.org.br', password: 'SenhaForte123' })).status, 200);
  });

  it('bloqueia requisições sem o cabeçalho anti-CSRF', async () => {
    const r = await ana.call('POST', '/auth/terms', undefined, { csrf: false });
    assert.equal(r.status, 403);
  });

  it('cada pessoa só enxerga o próprio espaço', async () => {
    const a = await ana.call('GET', '/spaces');
    assert.equal(a.json.spaces.length, 1);
    assert.equal(a.json.spaces[0].kind, 'personal');
    anaSpace = a.json.spaces[0].id;
    const ws = {
      rev: 0,
      folders: [{ id: 'f_unid', name: 'Unidade SP', children: [{ id: 'f_forn', name: 'Fornecedor Limpeza', children: [] }] }],
      files: { root: [], f_forn: [{ id: 'doc_ana1', name: 'Contrato Limpeza Sigiloso', value: 'R$ 5.000,00', endDate: '2027-04-02', contractType: 'Principal' }] },
      alerts: { f_unid: 60 },
    };
    assert.equal((await ana.call('PUT', `/spaces/${anaSpace}`, ws)).json.rev, 1);
    assert.equal((await ana.call('PUT', `/spaces/${anaSpace}/documents/doc_ana1/file`, undefined, { raw: PDF('conteudo-secreto-da-ana') })).status, 201);

    const b = await bia.call('GET', '/spaces');
    assert.equal(b.json.spaces.length, 1);
    assert.notEqual(b.json.spaces[0].id, anaSpace);
    assert.ok(!JSON.stringify(b.json).includes('Sigiloso'));
  });

  it('outra pessoa não acessa, não altera e não "puxa" documentos de quem não compartilhou', async () => {
    assert.equal((await bia.call('GET', '/documents/doc_ana1/file')).status, 404);
    assert.equal((await bia.call('PUT', `/spaces/${anaSpace}`, { rev: 1, folders: [], files: { root: [] }, alerts: {} })).status, 404);
    assert.equal((await bia.call('GET', `/spaces/${anaSpace}/members`)).status, 404);
    assert.equal((await bia.call('PUT', `/spaces/${anaSpace}/documents/doc_x/file`, undefined, { raw: PDF('x') })).status, 404);
    const biaSpace = (await bia.call('GET', '/spaces')).json.spaces[0].id;
    const steal = await bia.call('PUT', `/spaces/${biaSpace}`, { rev: 0, folders: [], files: { root: [{ id: 'doc_ana1', name: 'roubado' }] }, alerts: {} });
    assert.equal(steal.status, 403);
    const up = await bia.call('PUT', `/spaces/${biaSpace}/documents/doc_ana1/file`, undefined, { raw: PDF('sobrescrever') });
    assert.equal(up.status, 403);
  });

  it('o administrador não vê o conteúdo de ninguém', async () => {
    const s = await admin.call('GET', '/spaces');
    assert.ok(!JSON.stringify(s.json).includes('Sigiloso'));
    assert.equal((await admin.call('GET', '/documents/doc_ana1/file')).status, 404);
    assert.equal((await admin.call('GET', `/spaces/${anaSpace}/members`)).status, 404);
  });

  it('guarda contratos e arquivos criptografados (nada em texto aberto no banco ou no disco)', async () => {
    const dbBytes = fs.readFileSync(dbFile).toString('latin1') + (fs.existsSync(dbFile + '-wal') ? fs.readFileSync(dbFile + '-wal').toString('latin1') : '');
    assert.ok(!dbBytes.includes('Contrato Limpeza Sigiloso'));
    assert.ok(!dbBytes.includes('Fornecedor Limpeza'));
    const onDisk = fs.readdirSync(filesDir);
    assert.ok(onDisk.length >= 1 && onDisk.every((f) => /^[a-f0-9]{48}\.enc$/.test(f)));
    for (const f of onDisk) assert.ok(!fs.readFileSync(path.join(filesDir, f)).toString('latin1').includes('conteudo-secreto'));
  });

  it('recusa arquivos que não são PDF/DOC/DOCX de verdade', async () => {
    const r = await ana.call('PUT', `/spaces/${anaSpace}/documents/doc_fake/file`, undefined, { raw: Buffer.from('<script>alert(1)</script>') });
    assert.equal(r.status, 400);
  });

  it('compartilha uma pasta como LEITOR: a pessoa vê, baixa, mas não altera', async () => {
    const sh = await ana.call('POST', '/spaces/share', { fromSpaceId: anaSpace, folderId: 'f_unid', rev: 1 });
    assert.equal(sh.status, 201);
    shared = sh.json.spaceId;
    const own = (await ana.call('GET', '/spaces')).json.spaces;
    const personal = own.find((s: any) => s.kind === 'personal');
    assert.equal(personal.data.folders.length, 0, 'a pasta saiu do espaço pessoal');
    const sp = own.find((s: any) => s.id === shared);
    assert.equal(sp.name, 'Unidade SP');
    assert.equal(sp.data.files.f_forn[0].id, 'doc_ana1');
    assert.equal(sp.data.alerts.root, 60);

    // sem convite, a Bia continua sem acesso
    assert.equal((await bia.call('GET', '/documents/doc_ana1/file')).status, 404);
    // só o dono convida
    assert.equal((await bia.call('POST', `/spaces/${shared}/members`, { email: 'bia@renapsi.org.br', role: 'viewer' })).status, 404);
    const add = await ana.call('POST', `/spaces/${shared}/members`, { email: 'bia@renapsi.org.br', role: 'viewer' });
    assert.equal(add.status, 201);

    const bs = (await bia.call('GET', '/spaces')).json.spaces;
    const seen = bs.find((s: any) => s.id === shared);
    assert.equal(seen.role, 'viewer');
    assert.equal(seen.owner.name, 'Ana Lima');
    const file = await bia.call('GET', '/documents/doc_ana1/file');
    assert.equal(file.status, 200);
    assert.ok(file.buf.toString().includes('conteudo-secreto-da-ana'));
    assert.match(file.headers.get('content-security-policy') || '', /sandbox/);

    const write = await bia.call('PUT', `/spaces/${shared}`, { rev: seen.rev, folders: [], files: { root: [] }, alerts: {} });
    assert.equal(write.status, 403);
    assert.equal((await bia.call('PUT', `/spaces/${shared}/documents/doc_b/file`, undefined, { raw: PDF('b') })).status, 403);
    assert.equal((await bia.call('POST', '/documents/doc_ana1/extract', {})).status, 403);
    assert.equal((await bia.call('DELETE', `/spaces/${shared}`)).status, 403);
  });

  it('como EDITOR a pessoa altera; ao ser removida perde o acesso na hora', async () => {
    await ana.call('PATCH', `/spaces/${shared}/members/${biaId}`, { role: 'editor' });
    const seen = (await bia.call('GET', '/spaces')).json.spaces.find((s: any) => s.id === shared);
    const data = seen.data;
    data.files.root.push({ id: 'doc_bia1', name: 'Aditivo enviado pela Bia' });
    assert.equal((await bia.call('PUT', `/spaces/${shared}/documents/doc_bia1/file`, undefined, { raw: PDF('aditivo') })).status, 201);
    assert.equal((await bia.call('PUT', `/spaces/${shared}`, { rev: seen.rev, ...data })).status, 200);

    assert.equal((await ana.call('DELETE', `/spaces/${shared}/members/${biaId}`)).status, 204);
    assert.equal((await bia.call('GET', '/documents/doc_ana1/file')).status, 404);
    assert.ok(!(await bia.call('GET', '/spaces')).json.spaces.some((s: any) => s.id === shared));
  });

  it('documento excluído leva junto o arquivo', async () => {
    const sp = (await ana.call('GET', '/spaces')).json.spaces.find((s: any) => s.id === shared);
    sp.data.files.root = sp.data.files.root.filter((d: any) => d.id !== 'doc_bia1');
    assert.equal((await ana.call('PUT', `/spaces/${shared}`, { rev: sp.rev, ...sp.data })).status, 200);
    assert.equal((await ana.call('GET', '/documents/doc_bia1/file')).status, 404);
  });

  it('guarda planilhas de controle por pasta, criptografadas, e descarta as de pastas inexistentes', async () => {
    const mine = (await bia.call('GET', '/spaces')).json.spaces.find((s: any) => s.kind === 'personal');
    const sheet = { id: 'sh_1', name: 'Controle Planilha Sigilosa', cols: ['Contrato', 'Valor'], rows: [['Limpeza', 'R$ 10,00']], map: { objeto: 0, valor: 1 } };
    const body = { rev: mine.rev, folders: [{ id: 'f_plan', name: 'Planilhas', children: [] }], files: { root: [] }, alerts: {}, sheets: { f_plan: [sheet], f_sumiu: [sheet] } };
    assert.equal((await bia.call('PUT', `/spaces/${mine.id}`, body)).status, 200);
    const back = (await bia.call('GET', '/spaces')).json.spaces.find((s: any) => s.id === mine.id);
    assert.deepEqual(Object.keys(back.data.sheets), ['f_plan']);
    assert.equal(back.data.sheets.f_plan[0].rows[0][1], 'R$ 10,00');
    const dbBytes = fs.readFileSync(dbFile).toString('latin1') + (fs.existsSync(dbFile + '-wal') ? fs.readFileSync(dbFile + '-wal').toString('latin1') : '');
    assert.ok(!dbBytes.includes('Controle Planilha Sigilosa'));
  });

  it('guarda a gestão do contrato: documentos do fornecedor, renovação, pagamentos, histórico, mudanças da planilha e ligação ao OneDrive', async () => {
    const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    const mine = (await bia.call('GET', '/spaces')).json.spaces.find((s: any) => s.kind === 'personal');
    const sheet = { id: 'sh_g', name: 'Controle', cols: ['Nº', 'Fornecedor', 'Fim'], rows: [['G1', 'Fornecedor G', '01/01/2030']], map: { numero: 0, fornecedor: 1, fim: 2 },
      renew: { 'n:g1': { status: 'negociando', owner: 'Bia', notice: 60, index: 'IPCA' } }, caca: { 'n:g1|2026-12': { s: 'cob', v: 120.5, at: '2026-12-20' } },
      lastChange: { at: new Date().toISOString(), added: ['G1 · Fornecedor G'], removed: [], changed: [{ key: 'G1', field: 'Fim', from: '01/01/2029', to: '01/01/2030' }] },
      source: { kind: 'graph', url: 'https://empresa.sharepoint.com/:x:/s/j/abc', syncedAt: new Date().toISOString() } };
    const body = { rev: mine.rev, folders: [{ id: 'f_plan', name: 'Planilhas', children: [] }], alerts: {}, sheets: { f_plan: [sheet] },
      files: { root: [], f_plan: [{ id: 'doc_g', name: 'Contrato G', contractType: 'Principal', endDate: day(40), noticeDays: 30, renewal: { status: 'renovar', owner: 'Bia' },
        payments: { '2026-12': { paid: true, at: '2026-12-10', amount: 5380, nf: '1234' } }, history: [{ id: 'hx1', date: '2026-11-20', text: 'Proposta enviada', by: 'Bia' }] },
        { id: 'doc_g2', name: 'Aditivo G', contractType: 'Aditivo', parentId: 'doc_g', linkManual: true }] },
      vendors: { f_plan: { '11222333000144': { name: 'Fornecedor G', docs: [{ id: 'vd1', type: 'CNDT Trabalhista', valid: day(12) }], notas: [{ id: 'nf1', n: '77', dt: '2026-12-05', v: 120.5, c: 'f:doc_g' }] } }, f_sumiu: { '1': { docs: [] } } } };
    assert.equal((await bia.call('PUT', `/spaces/${mine.id}`, body)).status, 200);
    const back = (await bia.call('GET', '/spaces')).json.spaces.find((s: any) => s.id === mine.id).data;
    assert.deepEqual(Object.keys(back.vendors), ['f_plan'], 'documentos de pasta inexistente são descartados');
    assert.equal(back.vendors.f_plan['11222333000144'].docs[0].type, 'CNDT Trabalhista');
    assert.deepEqual(back.vendors.f_plan['11222333000144'].notas, [{ id: 'nf1', n: '77', dt: '2026-12-05', v: 120.5, c: 'f:doc_g' }]);
    assert.equal(back.sheets.f_plan[0].caca['n:g1|2026-12'].s, 'cob');
    const sh = back.sheets.f_plan[0];
    assert.equal(sh.renew['n:g1'].notice, 60);
    assert.equal(sh.lastChange.changed[0].to, '01/01/2030');
    assert.equal(sh.source.kind, 'graph');
    assert.equal(back.files.f_plan[0].noticeDays, 30);
    assert.equal(back.files.f_plan[0].renewal.status, 'renovar');
    assert.equal(back.files.f_plan[0].payments['2026-12'].amount, 5380, 'pagamentos guardados');
    assert.equal(back.files.f_plan[0].history[0].text, 'Proposta enviada', 'registros do histórico guardados');
    assert.equal(back.files.f_plan[1].linkManual, true, 'ligação feita à mão guardada');
    const bad = { ...body, rev: (await bia.call('GET', '/spaces')).json.spaces.find((s: any) => s.id === mine.id).rev, sheets: { f_plan: [{ ...sheet, source: { kind: 'graph', url: 'nao-e-link' } }] } };
    assert.equal((await bia.call('PUT', `/spaces/${mine.id}`, bad)).status, 400, 'link do OneDrive precisa ser um endereço válido');
  });

  it('detecta conflito de versão', async () => {
    const r = await ana.call('PUT', `/spaces/${shared}`, { rev: 0, folders: [], files: { root: [] }, alerts: {} });
    assert.equal(r.status, 409);
  });

  it('trocar a senha encerra as outras sessões', async () => {
    const other = new Client();
    await other.call('POST', '/auth/login', { email: 'ana@renapsi.org.br', password: 'SenhaForte123' });
    assert.equal((await other.call('GET', '/auth/me')).status, 200);
    assert.equal((await ana.call('POST', '/auth/password', { current: 'SenhaForte123', next: 'OutraSenha456' })).status, 204);
    assert.equal((await other.call('GET', '/auth/me')).status, 401);
    assert.equal((await ana.call('GET', '/auth/me')).status, 200, 'a sessão atual continua');
  });

  it('desativar a conta derruba a sessão imediatamente', async () => {
    assert.equal((await bia.call('GET', '/auth/me')).status, 200);
    await admin.call('PATCH', `/users/${biaId}`, { active: false });
    assert.equal((await bia.call('GET', '/auth/me')).status, 401);
    assert.equal((await bia.call('POST', '/auth/login', { email: 'bia@renapsi.org.br', password: 'SenhaForte123' })).status, 403);
  });

  it('bloqueia tentativas repetidas de senha', async () => {
    const c = new Client();
    for (let i = 0; i < 5; i++) await c.call('POST', '/auth/login', { email: 'kaua@renapsi.org.br', password: 'errada' + i });
    const r = await c.call('POST', '/auth/login', { email: 'kaua@renapsi.org.br', password: 'SenhaForte123' });
    assert.equal(r.status, 429);
  });

  it('transferência de titularidade só para conta desativada', async () => {
    assert.equal((await admin.call('POST', `/users/${anaId}/transfer`, { toUserId: adminId })).status, 400);
    const r = await admin.call('POST', `/users/${biaId}/transfer`, { toUserId: adminId });
    assert.equal(r.status, 200);
    const s = (await admin.call('GET', '/spaces')).json.spaces;
    assert.ok(s.some((x: any) => x.name === 'Arquivos de Bia Souza' && x.role === 'owner'));
    const audit = await admin.call('GET', '/audit');
    assert.ok(audit.json.entries.some((e: any) => e.action === 'user.transfer'));
    assert.ok(audit.json.entries.some((e: any) => e.action === 'file.view'));
  });

  it('avisos de vencimento: e-mail, webhook só do Teams/Slack e agenda com endereço secreto', async () => {
    const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    const br = (iso: string) => iso.split('-').reverse().join('/');
    const mine = (await ana.call('GET', '/spaces')).json.spaces.find((s: any) => s.kind === 'personal');
    const body = { rev: mine.rev, folders: [{ id: 'f_av', name: 'Avisos', children: [] }], alerts: {},
      files: { root: [], f_av: [{ id: 'doc_av', name: 'Contrato Limpeza Predial', contractType: 'Principal', endDate: day(40), noticeDays: 30, parties: ['Renapsi', 'Limpa Tudo Ltda'], cnpj: ['—', '11.222.333/0001-44'], value: 'R$ 900,00' },
        { id: 'doc_pag', name: 'Contrato Copeiragem', contractType: 'Principal', value: 'R$ 2.500,00', startDate: day(-20), payFrom: day(-40).slice(0, 7), parties: ['Renapsi', 'Copa Boa Ltda'] }] },
      vendors: { f_av: { '99888777000166': { name: 'Vigilância Forte', docs: [{ id: 'vd_av', type: 'CND Federal', valid: day(15) }] } } },
      sheets: { f_av: [{ id: 'sh_av', name: 'Controle', cols: ['Nº', 'Fornecedor', 'Fim', 'Status', 'CNPJ'], map: { numero: 0, fornecedor: 1, fim: 2, status: 3, cnpj: 4 },
        rows: [['PJ7', 'Vigilância Forte', br(day(20)), 'Vigente', '99.888.777/0001-66'], ['PJ8', 'Encerrada SA', br(day(5)), 'Encerrado', ''], ['AL1', 'Limpa Tudo', br(day(10)), 'Vigente', '11.222.333/0001-44']] }] } };
    assert.equal((await ana.call('PUT', `/spaces/${mine.id}`, body)).status, 200);

    assert.equal((await ana.call('PUT', '/notifications', { webhook: 'https://evil.example.com/hook' })).status, 400, 'webhook fora do Teams/Slack é recusado');
    assert.equal((await ana.call('PUT', '/notifications', { webhook: 'http://hooks.slack.com/x' })).status, 400, 'só https');
    const saved = await ana.call('PUT', '/notifications', { email: true, days: 30, frequency: 'daily' });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.email, true);
    assert.equal(saved.json.calendarUrl, null);

    const t = await ana.call('POST', '/notifications/test');
    assert.equal(t.status, 200);
    assert.equal(t.json.email, true);
    assert.equal(t.json.items, 4, 'prazo de aviso do contrato (o término está fora dos 30 dias), linha da planilha, certidão e pagamento atrasado; a encerrada e a repetida (mesmo CNPJ) ficam de fora');
    const mail = sentMail.at(-1);
    assert.equal(mail.to, 'ana@renapsi.org.br');
    assert.match(mail.text, /Avisar até aqui se não for renovar: Contrato Limpeza Predial/);
    assert.match(mail.text, /prazo de aviso vence em 10 dia/);
    assert.match(mail.text, /CND Federal de Vigilância Forte/);
    assert.match(mail.text, /Pagamentos em atraso ou da próxima semana \(1\)/);
    assert.match(mail.text, /Pagamento: Contrato Copeiragem .*atrasado há 20 dia\(s\).*R\$ 2\.500,00/);
    assert.match(mail.subject, /1 com pagamento atrasado/);
    assert.match(mail.text, /Vigilância Forte/);
    assert.doesNotMatch(mail.text, /Encerrada SA/);

    const cal = await ana.call('POST', '/notifications/calendar');
    assert.equal(cal.status, 201);
    const url: string = cal.json.calendarUrl;
    assert.match(url, /\/api\/agenda\/[A-Za-z0-9_-]{20,}\.ics$/);
    const feed = await fetch(url);
    assert.equal(feed.status, 200, 'a agenda abre sem login, só com o endereço secreto');
    assert.match(feed.headers.get('content-type') ?? '', /text\/calendar/);
    const ics = await feed.text();
    assert.match(ics, /BEGIN:VCALENDAR/);
    assert.match(ics, /SUMMARY:Vence: Contrato Limpeza Predial/);
    assert.match(ics, /SUMMARY:Avisar até aqui se não for renovar/);
    assert.match(ics, /TRIGGER:-P30D/);
    assert.equal((await fetch(base + '/agenda/token-invalido-de-teste-123456.ics')).status, 404);
    await ana.call('POST', '/notifications/calendar');
    assert.equal((await fetch(url)).status, 404, 'trocar o endereço desativa o antigo');
    assert.equal((await outsider.call('GET', '/notifications')).status, 401);
  });

  it('LGPD: a pessoa exporta os próprios dados', async () => {
    const r = await ana.call('GET', '/me/export');
    assert.equal(r.status, 200);
    assert.equal(r.json.account.email, 'ana@renapsi.org.br');
    assert.ok(r.json.account.terms.acceptedAt);
    assert.ok(!('passwordHash' in r.json.account));
    assert.ok(r.json.spaces.length >= 2);
  });

  it('leitura por IA: só de documento acessível e sem repasse livre', async () => {
    assert.equal((await ana.call('POST', '/ai/messages', { messages: [] })).status, 404);
    assert.equal((await ana.call('POST', '/documents/doc_ana1/extract', {})).status, 503); // IA não configurada no teste
    assert.equal((await admin.call('POST', '/documents/doc_ana1/extract', {})).status, 404);
  });

  it('busca de colegas devolve só nome e e-mail de contas ativas', async () => {
    const r = await ana.call('GET', '/directory?q=renapsi');
    assert.ok(r.json.users.every((u: any) => Object.keys(u).sort().join() === 'email,id,name'));
    assert.ok(!r.json.users.some((u: any) => u.email === 'bia@renapsi.org.br'), 'conta desativada não aparece');
    assert.ok(!r.json.users.some((u: any) => u.email === 'ana@renapsi.org.br'), 'não lista a própria pessoa');
  });

  it('sair encerra a sessão no navegador', async () => {
    await ana.call('POST', '/auth/logout');
    assert.equal(ana.cookie, '');
    assert.equal((await ana.call('GET', '/spaces')).status, 401);
  });

  it('entra com Google só com e-mail do domínio permitido', async () => {
    const ok = await outsider.call('POST', '/auth/oauth', { provider: 'google', idToken: await signGoogle({ email: 'novo@renapsi.org.br', email_verified: true, name: 'Pessoa Nova' }) });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.user.initials, 'PN');
    const bad = await new Client().call('POST', '/auth/oauth', { provider: 'google', idToken: await signGoogle({ email: 'x@gmail.com', email_verified: true, name: 'X' }) });
    assert.equal(bad.status, 403);
    const wrongAud = await new Client().call('POST', '/auth/oauth', { provider: 'google', idToken: await signGoogle({ email: 'y@renapsi.org.br', email_verified: true, name: 'Y' }, 'outro-app') });
    assert.equal(wrongAud.status, 401);
  });
});
