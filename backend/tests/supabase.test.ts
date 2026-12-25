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

  it('no padrão, quem se cadastra entra direto como usuário comum', async () => {
    const novo = await createFakeSupabase();
    const conta = async (n: string) => (await novo.call(null, 'POST', '/auth/v1/signup', { email: n + '@x.com', password: 'senha12345' })).body as Session;
    await novo.rpc(await conta('um'), 'enter', { terms: true });
    const dois = await conta('dois'), r = await novo.rpc(dois, 'enter', { terms: true });
    assert.equal(r.pending, undefined); assert.equal(r.user.role, 'user');
    assert.equal((await novo.rpc(dois, 'spaces')).spaces.length, 1);
  });

  it('com a aprovação ligada, a primeira conta é administradora e as outras esperam', async () => {
    await sb.db.query('update autec.settings set require_approval = true');
    assert.equal((await sb.rpc(ana, 'enter', { login: true, terms: true })).user.role, 'admin');
    for (const s of [bia, caio]) {
      assert.equal((await sb.rpc(s, 'enter', { terms: true })).pending, true);
      await assert.rejects(sb.rpc(s, 'spaces'), status(401));
    }
    const users = (await sb.rpc(ana, 'users')).users;
    idBia = users.find((u: any) => u.name === 'bia').id; idCaio = users.find((u: any) => u.name === 'caio').id;
    await sb.rpc(ana, 'user.approve', { id: idBia }); await sb.rpc(ana, 'user.approve', { id: idCaio });
    assert.equal((await sb.rpc(bia, 'enter')).user.role, 'user');
  });

  it('sem entrar, só a configuração pública responde', async () => {
    assert.equal((await sb.rpc(null, 'config')).ok, true);
    for (const op of ['spaces', 'users', 'export', 'enter', 'usage']) await assert.rejects(sb.rpc(null, op), status(401));
  });

  it('ninguém lê nem grava nas tabelas direto', async () => {
    const who = sb.claims(ana.access_token);
    for (const t of ['settings', 'profiles', 'spaces', 'space_members', 'space_documents', 'document_texts', 'audit_log']) {
      await assert.rejects(sb.as(who, `select * from autec.${t}`), /permission denied/);
      await assert.rejects(sb.as(null, `select * from autec.${t}`), /permission denied/);
    }
    for (const f of ['autec.usage()', "autec.fail(400, 'x')", "autec.log(1, 'x')", 'autec.members_json(1)']) await assert.rejects(sb.as(who, `select ${f}`), /permission denied/);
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
    for (const [op, a] of [['users', {}], ['audit', {}], ['usage', {}], ['user.update', { id: idBia, role: 'admin' }], ['user.password', { id: idCaio, password: 'outra12345' }], ['user.transfer', { id: idCaio, to: idBia }]] as const)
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
    assert.equal(JSON.stringify((await sb.db.query('select * from autec.settings')).rows).includes(token), false);
    await sb.rpc(ana, 'notices.off');
    await assert.rejects(sb.rpc(null, 'notices.due', {}, h), status(401));
  });

  it('sair de todos os aparelhos vale na hora', async () => {
    await sb.rpc(caio, 'logout.all');
    await assert.rejects(sb.rpc(caio, 'spaces'), status(401));
  });
});
