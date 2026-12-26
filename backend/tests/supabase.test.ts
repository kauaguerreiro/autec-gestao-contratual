import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeSupabase, type Session } from './support/fakeSupabase.js';

type SB = Awaited<ReturnType<typeof createFakeSupabase>>;
const PDF = Buffer.from('%PDF-1.4 teste');
const doc = (id: string) => ({ id, name: id + '.pdf', hasBlob: true });
const space = (over: object = {}) => ({ folders: [], files: { root: [] }, alerts: {}, sheets: {}, vendors: {}, ...over });
const status = (n: number) => (e: any) => { assert.equal(e.status, n, e.message); return true; };

describe('Supabase: banco e regras de acesso', () => {
  let sb: SB, ana: Session, bia: Session, caio: Session;
  const signup = async (name: string) => (await sb.call(null, 'POST', '/auth/v1/signup', { email: name + '@x.com', password: 'senha12345', data: { name } })).body as Session;
  const personal = async (s: Session) => (await sb.rpc(s, 'spaces')).spaces.find((x: any) => x.kind === 'personal');
  const upload = async (s: Session, sid: number, id: string) => {
    await sb.rpc(s, 'file.claim', { id: sid, doc: id });
    return (await sb.call(s, 'POST', '/storage/v1/object/autec-docs/' + id, PDF, 'application/pdf')).status;
  };
  const read = async (s: Session | null, id: string) => (await sb.call(s, 'GET', '/storage/v1/object/authenticated/autec-docs/' + id)).status;
  let sid: number, idBia: number, idCaio: number;

  before(async () => {
    sb = await createFakeSupabase();
    ana = await signup('ana'); bia = await signup('bia'); caio = await signup('caio');
  });

  it('quem cria a empresa é o administrador; os colegas entram por convite', async () => {
    const r = await sb.rpc(ana, 'enter', { login: true, terms: true, company: 'Alfa' });
    assert.equal(r.user.role, 'admin'); assert.equal(r.user.company, 'Alfa');
    for (const [s, n] of [[bia, 'bia'], [caio, 'caio']] as const) {
      const { token } = await sb.rpc(ana, 'invite.create', { email: n.toUpperCase() + '@x.com', role: 'user' });
      assert.deepEqual(await sb.rpc(null, 'invite.info', { token }), { company: 'Alfa', email: n + '@x.com' });
      const u = (await sb.rpc(s, 'enter', { terms: true, invite: token })).user;
      assert.equal(u.role, 'user'); assert.equal(u.company, 'Alfa');
      assert.deepEqual(await sb.rpc(null, 'invite.info', { token }), {}, 'o convite serve uma vez');
    }
    const users = (await sb.rpc(ana, 'users')).users;
    idBia = users.find((u: any) => u.name === 'bia').id; idCaio = users.find((u: any) => u.name === 'caio').id;
  });

  it('sem entrar, só a configuração pública responde', async () => {
    assert.equal((await sb.rpc(null, 'config')).ok, true);
    for (const op of ['spaces', 'users', 'export', 'enter', 'usage']) await assert.rejects(sb.rpc(null, op), status(401));
  });

  it('ninguém lê nem grava nas tabelas direto', async () => {
    const who = sb.claims(ana.access_token);
    for (const t of ['settings', 'companies', 'invites', 'profiles', 'spaces', 'space_members', 'space_documents', 'document_texts', 'audit_log']) {
      await assert.rejects(sb.as(who, `select * from autec.${t}`), /permission denied/);
      await assert.rejects(sb.as(null, `select * from autec.${t}`), /permission denied/);
    }
    for (const f of ['autec.usage(1)', 'autec.new_secret()', "autec.fail(400, 'x')", "autec.log(1, 'x')", 'autec.members_json(1)']) await assert.rejects(sb.as(who, `select ${f}`), /permission denied/);
  });

  it('salva com controle de versão e guarda o arquivo', async () => {
    const p = await personal(ana);
    assert.equal(await upload(ana, p.id, 'd1'), 200);
    const data = space({ folders: [{ id: 'f1', name: 'Obras', children: [] }], files: { root: [doc('d1')], f1: [doc('d2')] } });
    assert.equal((await sb.rpc(ana, 'space.save', { id: p.id, rev: 0, data })).rev, 1);
    await assert.rejects(sb.rpc(ana, 'space.save', { id: p.id, rev: 0, data }), status(409));
    await assert.rejects(sb.rpc(ana, 'space.save', { id: p.id, rev: 1, data: space({ files: { root: [doc('d1'), doc('d1')] } }) }), status(400));
    await assert.rejects(sb.rpc(ana, 'space.save', { id: p.id, rev: 1, data: space({ files: { root: [{ name: 'sem id' }] } }) }), status(400));
    assert.equal(await read(ana, 'd1'), 200);
  });

  it('uma pessoa não alcança nada da outra', async () => {
    const a = await personal(ana), b = await personal(bia);
    assert.equal((await sb.rpc(bia, 'spaces')).spaces.length, 1);
    await assert.rejects(sb.rpc(bia, 'space.save', { id: a.id, rev: 1, data: space() }), status(404));
    await assert.rejects(sb.rpc(bia, 'members', { id: a.id }), status(404));
    assert.equal(await read(bia, 'd1'), 400); assert.equal(await read(null, 'd1'), 400);
    // tentar "puxar" o documento alheio para o próprio espaço
    await assert.rejects(sb.rpc(bia, 'space.save', { id: b.id, rev: 0, data: space({ files: { root: [doc('d1')] } }) }), status(403));
    await assert.rejects(sb.rpc(bia, 'file.claim', { id: b.id, doc: 'd1' }), status(403));
    assert.equal((await sb.call(bia, 'POST', '/storage/v1/object/autec-docs/d1', PDF)).status, 403);
    assert.equal((await sb.call(bia, 'POST', '/storage/v1/object/autec-docs/sem-reserva', PDF)).status, 403);
    await sb.call(bia, 'DELETE', '/storage/v1/object/autec-docs', { prefixes: ['d1'] });
    assert.equal(await read(ana, 'd1'), 200);
    await sb.rpc(ana, 'text.put', { doc: 'd1', sig: 's', text: 'segredo' });
    assert.deepEqual((await sb.rpc(bia, 'text.get', { docs: ['d1'] })).texts, {});
    assert.equal((await sb.rpc(ana, 'text.get', { docs: ['d1'] })).texts.d1.text, 'segredo');
    await assert.rejects(sb.rpc(bia, 'text.put', { doc: 'd1', sig: 's', text: 'x' }), status(404));
  });

  it('quem não é administrador não administra', async () => {
    for (const [op, a] of [['users', {}], ['audit', {}], ['company.get', {}], ['company.rename', { name: 'x' }], ['invite.create', { email: 'z@x.com', role: 'admin' }], ['invite.delete', { id: 1 }], ['usage', {}], ['user.update', { id: idBia, role: 'admin' }], ['user.password', { id: idCaio, password: 'outra12345' }], ['user.transfer', { id: idCaio, to: idBia }]] as const)
      await assert.rejects(sb.rpc(bia, op, a), status(403));
    // dizer-se administrador nos dados do próprio cadastro não adianta
    await sb.db.query(`update auth.users set raw_user_meta_data = '{"role":"admin"}' where email = 'bia@x.com'`);
    assert.equal((await sb.rpc(bia, 'enter')).user.role, 'user');
  });

  it('compartilha uma pasta sem perder nem inventar documentos', async () => {
    const p = await personal(ana);
    const rest = space({ files: { root: [doc('d1')] } }), part = space({ files: { root: [doc('d2')] } });
    await assert.rejects(sb.rpc(ana, 'space.share', { from: p.id, rev: p.rev, name: 'Obras', rest: space(), part }), status(409));
    sid = (await sb.rpc(ana, 'space.share', { from: p.id, rev: p.rev, name: 'Obras', rest, part })).spaceId;
    assert.equal(await upload(ana, sid, 'd2'), 200);
    assert.equal(await read(bia, 'd2'), 400);
    await sb.rpc(ana, 'member.add', { id: sid, email: 'BIA@x.com', role: 'viewer' });
    assert.equal(await read(bia, 'd2'), 200); assert.equal(await read(bia, 'd1'), 400);
    const s = (await sb.rpc(bia, 'spaces')).spaces.find((x: any) => x.id === sid);
    assert.equal(s.role, 'viewer');
    await assert.rejects(sb.rpc(bia, 'space.save', { id: sid, rev: s.rev, data: part }), status(403));
    await assert.rejects(sb.rpc(bia, 'file.claim', { id: sid, doc: 'novo' }), status(403));
    await assert.rejects(sb.rpc(bia, 'member.add', { id: sid, email: 'caio@x.com', role: 'editor' }), status(403));
    await assert.rejects(sb.rpc(bia, 'member.role', { id: sid, userId: idBia, role: 'editor' }), status(403));
    await sb.rpc(ana, 'member.role', { id: sid, userId: idBia, role: 'editor' });
    assert.equal(await upload(bia, sid, 'd3'), 200);
  });

  it('arquivo removido do contrato pode ser apagado; em uso, não', async () => {
    const s = (await sb.rpc(bia, 'spaces')).spaces.find((x: any) => x.id === sid);
    const both = space({ files: { root: [doc('d2'), doc('d3')] } });
    const r1 = (await sb.rpc(bia, 'space.save', { id: sid, rev: s.rev, data: both })).rev;
    await sb.call(bia, 'DELETE', '/storage/v1/object/autec-docs', { prefixes: ['d3'] });
    assert.equal(await read(bia, 'd3'), 200);
    const r = await sb.rpc(bia, 'space.save', { id: sid, rev: r1, data: space({ files: { root: [doc('d2')] } }) });
    assert.deepEqual(r.removed, ['d3']);
    await sb.rpc(bia, 'file.purged', { docs: ['d3'] });
    assert.deepEqual((await sb.rpc(bia, 'spaces')).trash, ['d3'], 'enquanto o arquivo existir, continua na lixeira');
    await sb.call(bia, 'DELETE', '/storage/v1/object/autec-docs', { prefixes: ['d3'] });
    await sb.rpc(bia, 'file.purged', { docs: ['d3'] });
    assert.deepEqual((await sb.rpc(bia, 'spaces')).trash, []);
    assert.equal(sb.blobs.has('d3'), false);
  });

  it('sair do espaço tira o acesso na hora', async () => {
    await sb.rpc(bia, 'member.remove', { id: sid, userId: idBia });
    assert.equal(await read(bia, 'd2'), 400);
    await assert.rejects(sb.rpc(ana, 'member.remove', { id: sid, userId: 1 }), status(400));
  });

  it('para de aceitar arquivos antes de passar do plano grátis', async () => {
    const p = await personal(ana);
    await sb.db.query('update autec.settings set max_files_bytes = 1');
    await assert.rejects(sb.rpc(ana, 'file.claim', { id: p.id, doc: 'cheio' }), status(507));
    await sb.db.query('update autec.settings set max_files_bytes = 1000000000');
    await sb.db.query('update autec.companies set max_files_bytes = 1');
    await assert.rejects(sb.rpc(ana, 'file.claim', { id: p.id, doc: 'cheio' }), status(507), 'limite do plano da empresa');
    await sb.db.query('update autec.companies set max_files_bytes = null');
  });

  it('troca de senha pelo administrador e desativação encerram as sessões', async () => {
    await assert.rejects(sb.rpc(ana, 'user.password', { id: idBia, password: 'curta1' }), status(400));
    await sb.rpc(ana, 'user.password', { id: idBia, password: 'novasenha99' });
    await assert.rejects(sb.rpc(bia, 'spaces'), status(401));
    const again = await sb.call(null, 'POST', '/auth/v1/token?grant_type=password', { email: 'bia@x.com', password: 'novasenha99' });
    assert.equal(again.status, 200); bia = again.body as Session;
    assert.equal(JSON.stringify((await sb.rpc(ana, 'audit')).entries).includes('novasenha99'), false);
    await assert.rejects(sb.rpc(ana, 'user.update', { id: 1, active: false }), status(400));
    await sb.rpc(ana, 'user.update', { id: idBia, active: false });
    await assert.rejects(sb.rpc(bia, 'spaces'), status(401));
    await assert.rejects(sb.rpc(bia, 'enter'), status(403));
  });

  it('transfere os arquivos de quem saiu e registra na auditoria', async () => {
    await assert.rejects(sb.rpc(ana, 'user.transfer', { id: idCaio, to: 1 }), status(400));
    assert.equal((await sb.rpc(ana, 'user.transfer', { id: idBia, to: idCaio })).spaces, 1);
    assert.ok((await sb.rpc(caio, 'spaces')).spaces.some((s: any) => s.name === 'Arquivos de bia' && s.role === 'owner'));
    assert.ok((await sb.rpc(ana, 'audit')).entries.some((e: any) => e.action === 'user.transfer'));
  });

  it('excluir o espaço manda os arquivos para a lixeira do dono', async () => {
    assert.deepEqual((await sb.rpc(ana, 'space.delete', { id: sid })).removed, ['d2']);
    assert.deepEqual((await sb.rpc(ana, 'spaces')).trash, ['d2']);
    await assert.rejects(sb.rpc(ana, 'space.delete', { id: (await personal(ana)).id }), status(400));
  });

  it('avisos por e-mail: só com a chave, só de quem ligou, com aditivo e distrato', async () => {
    const day = (n: number) => new Date(Date.now() - 3 * 36e5 + n * 864e5).toISOString().slice(0, 10);
    const c = (id: string, end: string, over: object = {}) => ({ ...doc(id), contractType: 'Principal', endDate: end, ...over });
    const p = await personal(ana);
    const root = [c('n1', day(5)), c('n2', day(200)), c('n3', day(-3)), c('n3a', day(90), { contractType: 'Aditivo', parentId: 'n3' }),
      c('n4', day(-3)), c('n4d', '—', { contractType: 'Distrato', parentId: 'n4' }), c('n5', '—'), c('n6', '2026-02-31'), c('n7', day(-10))];
    await sb.rpc(ana, 'space.save', { id: p.id, rev: p.rev, data: space({ files: { root } }) });
    await assert.rejects(sb.rpc(null, 'notices.due', { force: true }), status(401));
    await assert.rejects(sb.rpc(caio, 'notices.token'), status(403));
    await assert.rejects(sb.rpc(ana, 'notices.due', { force: true }, { 'x-autec-token': 'errada' }), status(401));
    const { token } = await sb.rpc(ana, 'notices.token'), h = { 'x-autec-token': token };
    assert.equal((await sb.rpc(null, 'notices.due', { force: true }, h)).people.length, 0, 'ninguém ligou ainda');
    await assert.rejects(sb.rpc(null, 'spaces', {}, h), status(401));
    await assert.rejects(sb.rpc(ana, 'notices.save', { days: 9999 }), status(400));
    assert.equal((await sb.rpc(ana, 'notices.save', { email: true, days: 30, frequency: 'daily' })).email, true);
    const due = (await sb.rpc(null, 'notices.due', {}, h)).people;
    assert.deepEqual(due.map((x: any) => x.email), ['ana@x.com']);
    assert.deepEqual(due[0].items.map((x: any) => x.name), ['n6.pdf', 'n7.pdf', 'n1.pdf']);
    assert.equal(JSON.stringify((await sb.db.query('select * from autec.companies')).rows).includes(token), false);
    await sb.rpc(ana, 'notices.off');
    await assert.rejects(sb.rpc(null, 'notices.due', {}, h), status(401));
  });

  it('sair de todos os aparelhos vale na hora', async () => {
    await sb.rpc(caio, 'logout.all');
    await assert.rejects(sb.rpc(caio, 'spaces'), status(401));
  });
});

describe('Supabase: uma empresa contra a outra', () => {
  let sb: SB, ana: Session, bia: Session, zeca: Session, idAna: number, idZeca: number, tokenAna: string;
  const signup = async (name: string) => (await sb.call(null, 'POST', '/auth/v1/signup', { email: name + '@x.com', password: 'senha12345', data: { name } })).body as Session;
  const me = async (s: Session) => (await sb.rpc(s, 'enter')).user;
  const mine = async (s: Session) => (await sb.rpc(s, 'spaces')).spaces.find((x: any) => x.kind === 'personal');
  const names = async (s: Session) => (await sb.rpc(s, 'users')).users.map((u: any) => u.name);

  before(async () => {
    sb = await createFakeSupabase();
    ana = await signup('ana'); zeca = await signup('zeca'); bia = await signup('bia');
    await sb.rpc(ana, 'enter', { terms: true, company: 'Alfa' }); await sb.rpc(zeca, 'enter', { terms: true, company: 'Zeta' });
    idAna = (await me(ana)).id; idZeca = (await me(zeca)).id;
    const p = await mine(ana);
    await sb.rpc(ana, 'file.claim', { id: p.id, doc: 'a1' });
    await sb.call(ana, 'POST', '/storage/v1/object/autec-docs/a1', PDF, 'application/pdf');
    await sb.rpc(ana, 'space.save', { id: p.id, rev: 0, data: space({ folders: [{ id: 'f', name: 'Obras', children: [] }], files: { root: [{ ...doc('a1'), contractType: 'Principal', endDate: '2020-01-01' }], f: [doc('a2')] } }) });
  });

  it('cada administrador só enxerga e só mexe na própria empresa', async () => {
    assert.equal((await me(zeca)).role, 'admin');
    assert.deepEqual(await names(ana), ['ana']); assert.deepEqual(await names(zeca), ['zeca']);
    assert.equal((await sb.rpc(zeca, 'audit', { limit: 500 })).entries.some((e: any) => e.user === 'ana'), false);
    for (const [op, a] of [['user.password', { id: idAna, password: 'invadida123' }], ['user.update', { id: idAna, active: false }], ['user.update', { id: idAna, role: 'user' }], ['user.transfer', { id: idAna, to: idZeca }]] as const)
      await assert.rejects(sb.rpc(zeca, op, a), status(404));
    assert.equal((await sb.call(null, 'POST', '/auth/v1/token?grant_type=password', { email: 'ana@x.com', password: 'senha12345' })).status, 200);
    assert.equal((await sb.rpc(zeca, 'usage')).files, 0); assert.equal((await sb.rpc(ana, 'usage')).files, PDF.length);
  });

  it('não acha, não convida para espaço e não abre nada da outra empresa', async () => {
    assert.deepEqual((await sb.rpc(zeca, 'directory', { q: 'x.com' })).users, []);
    assert.deepEqual((await sb.rpc(zeca, 'directory', { q: 'ana' })).users, []);
    const p = await mine(ana), d = p.data;
    const sid = (await sb.rpc(ana, 'space.share', { from: p.id, rev: p.rev, name: 'Obras', rest: space({ files: { root: d.files.root } }), part: space({ files: { root: [doc('a2')] } }) })).spaceId;
    await assert.rejects(sb.rpc(ana, 'member.add', { id: sid, email: 'zeca@x.com', role: 'viewer' }), status(404));
    assert.equal((await sb.call(zeca, 'GET', '/storage/v1/object/authenticated/autec-docs/a1')).status, 400);
    await assert.rejects(sb.rpc(zeca, 'members', { id: sid }), status(404));
    // mesmo com acesso total ao banco, a mistura é recusada
    const [ca, cz] = (await sb.db.query<any>('select company_id c from autec.profiles where id in ($1, $2) order by id', [idAna, idZeca])).rows.map((x) => x.c);
    for (const c of [ca, cz]) await assert.rejects(sb.db.query("insert into autec.space_members (space_id, user_id, company_id, role) values ($1, $2, $3, 'viewer')", [sid, idZeca, c]), /foreign key/);
    await assert.rejects(sb.db.query("insert into autec.spaces (kind, owner_id, company_id) values ('shared', $1, $2)", [idAna, cz]), /foreign key/);
  });

  it('a chave de avisos de uma empresa não mostra a outra', async () => {
    for (const s of [ana, zeca]) await sb.rpc(s, 'notices.save', { email: true, frequency: 'daily' });
    tokenAna = (await sb.rpc(ana, 'notices.token')).token;
    assert.equal((await sb.rpc(zeca, 'notices.get')).mailConfigured, false);
    const { token } = await sb.rpc(zeca, 'notices.token');
    assert.deepEqual((await sb.rpc(null, 'notices.due', {}, { 'x-autec-token': token })).people, []);
    assert.deepEqual((await sb.rpc(null, 'notices.due', {}, { 'x-autec-token': tokenAna })).people.map((x: any) => x.email), ['ana@x.com']);
    await sb.rpc(zeca, 'notices.off');
    assert.equal((await sb.rpc(ana, 'notices.get')).mailConfigured, true);
  });

  it('convite: só para o e-mail convidado, com prazo, cancelável e trocável', async () => {
    const make = async () => (await sb.rpc(ana, 'invite.create', { email: 'bia@x.com', role: 'user' })).token;
    const t1 = await make(), t2 = await make(), intruso = await signup('intruso');
    await assert.rejects(sb.rpc(bia, 'enter', { invite: t1 }), status(410), 'o link antigo para de valer');
    await assert.rejects(sb.rpc(intruso, 'enter', { invite: t2 }), status(410));
    await assert.rejects(sb.rpc(bia, 'enter', { invite: 'x'.repeat(64) }), status(410));
    await sb.db.query("update autec.invites set expires_at = now() - interval '1 minute'");
    await assert.rejects(sb.rpc(bia, 'enter', { invite: t2 }), status(410));
    const t3 = await make(), id = (await sb.rpc(ana, 'company.get')).invites[0].id;
    await sb.rpc(zeca, 'invite.delete', { id });
    assert.equal((await sb.rpc(ana, 'company.get')).invites.length, 1, 'outra empresa não cancela');
    assert.deepEqual((await sb.rpc(zeca, 'company.get')).invites, []);
    await sb.rpc(ana, 'invite.delete', { id });
    await assert.rejects(sb.rpc(bia, 'enter', { invite: t3 }), status(410));
    assert.equal(JSON.stringify((await sb.db.query('select * from autec.audit_log')).rows).includes(t3), false);
    await assert.rejects(sb.rpc(ana, 'invite.create', { email: 'ana@x.com', role: 'user' }), status(409));
    await assert.rejects(sb.rpc(ana, 'invite.create', { email: 'nada', role: 'user' }), status(400));
    await assert.rejects(sb.rpc(ana, 'invite.create', { email: 'bia@x.com', role: 'dono' }), status(400));
  });

  it('quem criou conta sem abrir o convite ainda pode aceitar, se não tiver nada guardado', async () => {
    assert.equal((await sb.rpc(bia, 'enter', { terms: true, company: 'Engano' })).user.company, 'Engano');
    await sb.rpc(bia, 'spaces');
    const { token } = await sb.rpc(ana, 'invite.create', { email: 'bia@x.com', role: 'user' });
    const u = (await sb.rpc(bia, 'enter', { login: true, invite: token })).user;
    assert.equal(u.company, 'Alfa'); assert.equal(u.role, 'user');
    assert.equal((await sb.rpc(bia, 'spaces')).spaces.length, 1);
    assert.deepEqual(await names(ana), ['ana', 'bia']);
    assert.equal((await sb.db.query("select 1 from autec.companies where name = 'Engano'")).rows.length, 0);
    // quem já tem contratos não é levado
    const t = (await sb.rpc(zeca, 'invite.create', { email: 'ana@x.com', role: 'user' })).token;
    await assert.rejects(sb.rpc(ana, 'enter', { invite: t }), status(409));
    assert.equal((await me(ana)).company, 'Alfa');
  });

  it('empresa suspensa perde o acesso na hora, sem afetar a outra', async () => {
    await sb.db.query("update autec.companies set active = false where name = 'Alfa'");
    await assert.rejects(sb.rpc(ana, 'spaces'), status(401)); await assert.rejects(sb.rpc(ana, 'enter'), status(403));
    assert.equal((await sb.call(ana, 'GET', '/storage/v1/object/authenticated/autec-docs/a1')).status, 400);
    await assert.rejects(sb.rpc(null, 'notices.due', {}, { 'x-autec-token': tokenAna }), status(401));
    assert.equal((await sb.rpc(zeca, 'spaces')).spaces.length, 1);
    await sb.db.query('update autec.companies set active = true');
    assert.equal((await sb.call(ana, 'GET', '/storage/v1/object/authenticated/autec-docs/a1')).status, 200);
  });

  it('com a criação de empresas fechada, só entra quem tem convite', async () => {
    await sb.db.query('update autec.settings set allow_signup = false');
    const dani = await signup('dani');
    await assert.rejects(sb.rpc(dani, 'enter', { company: 'Nova' }), status(403));
    const { token } = await sb.rpc(zeca, 'invite.create', { email: 'dani@x.com', role: 'admin' });
    assert.equal((await sb.rpc(dani, 'enter', { invite: token })).user.role, 'admin');
  });

  it('a atualização mantém contas e contratos que já existiam', async () => {
    const old = await createFakeSupabase(async (db, next) => {
      if (!next.includes('empresas')) return;
      await db.exec(`insert into auth.users (email) values ('um@x.com'), ('dois@x.com');
        insert into autec.profiles (uid, name, email, role, pending) select id, email, email, case when email like 'um%' then 'admin' else 'user' end, email like 'dois%' from auth.users;
        insert into autec.spaces (kind, owner_id, data, rev) select 'personal', id, '{"folders":[],"files":{"root":[{"id":"x1"}]}}', 3 from autec.profiles where role = 'admin';
        insert into autec.space_members (space_id, user_id, role) select id, owner_id, 'owner' from autec.spaces;
        insert into autec.audit_log (user_id, action) select id, 'auth.register' from autec.profiles;`);
    });
    const rows = (await old.db.query<any>(`select p.email, p.active, c.name, s.rev, m.role from autec.profiles p join autec.companies c on c.id = p.company_id
      left join autec.spaces s on s.owner_id = p.id and s.company_id = c.id left join autec.space_members m on m.space_id = s.id and m.company_id = c.id order by p.email desc`)).rows;
    assert.deepEqual(rows, [{ email: 'um@x.com', active: true, name: 'Minha empresa', rev: 3, role: 'owner' }, { email: 'dois@x.com', active: false, name: 'Minha empresa', rev: null, role: null }]);
    assert.equal((await old.db.query('select 1 from autec.audit_log where company_id is null')).rows.length, 0);
  });
});
