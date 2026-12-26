/**
 * Supabase de mentira para testes: Postgres de verdade (em memória, PGlite) com a migração do Autec,
 * mais o mínimo das rotas de Auth, Data API e Storage que o site usa. Não vai para produção.
 * Para abrir o site ligado nele:  npx tsx tests/support/fakeSupabase.ts 5190
 */
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// o que a plataforma já traz pronto (papéis, auth.* e storage.*), reduzido ao que a migração usa
const PLATFORM = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema extensions; create extension pgcrypto with schema extensions;
create schema auth; create schema storage;
grant usage on schema public, auth, storage to anon, authenticated;
create table auth.users (id uuid primary key default gen_random_uuid(), email text unique, encrypted_password text, raw_user_meta_data jsonb, updated_at timestamptz);
create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid references auth.users(id) on delete cascade);
alter table auth.users enable row level security; alter table auth.sessions enable row level security;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, metadata jsonb, unique (bucket_id, name));
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to anon, authenticated;
`;

export type Session = { access_token: string; refresh_token: string; expires_in: number; user: { id: string; email: string } };
type Claims = { sub: string; session_id: string } | null;
const json = (status: number, body: unknown) => ({ status, body });

export async function createFakeSupabase(between?: (db: PGlite, next: string) => Promise<unknown>) {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(PLATFORM);
  const dir = path.join(root, 'supabase/migrations');
  for (const f of fs.readdirSync(dir).sort()) { await between?.(db, f); await db.exec(fs.readFileSync(path.join(dir, f), 'utf8')); }
  const blobs = new Map<string, { type: string; body: Buffer }>();
  const refresh = new Map<string, string>(); // refresh token -> sessão

  /** Roda como a API roda: com o papel do visitante e o JWT dele, nunca como dono do banco. */
  const as = <T = any>(who: Claims, sql: string, params: unknown[] = [], headers: object = {}): Promise<T[]> =>
    db.transaction(async (tx) => {
      await tx.query("select set_config('request.jwt.claims', $1, true)", [who ? JSON.stringify({ ...who, role: 'authenticated' }) : '']);
      await tx.query("select set_config('request.headers', $1, true)", [JSON.stringify(headers)]);
      await tx.exec(`set local role ${who ? 'authenticated' : 'anon'}`);
      return (await tx.query<T>(sql, params)).rows;
    });
  const claims = (token?: string): Claims => {
    try { return token ? JSON.parse(Buffer.from(token, 'base64url').toString()) : null; } catch { return null; }
  };
  const open = async (u: { id: string; email: string }): Promise<Session> => {
    const s = (await db.query<{ id: string }>('insert into auth.sessions (user_id) values ($1) returning id', [u.id])).rows[0].id;
    const r = crypto.randomUUID(); refresh.set(r, s);
    return { access_token: Buffer.from(JSON.stringify({ sub: u.id, session_id: s })).toString('base64url'), refresh_token: r, expires_in: 3600, user: u };
  };
  const checkPassword = async (email: string, pw: string) =>
    (await db.query<{ id: string; email: string }>('select id, email from auth.users where email = lower($1) and encrypted_password = extensions.crypt($2, encrypted_password)', [email, pw])).rows[0];

  async function handle(method: string, url: URL, token: string | undefined, raw: Buffer, headers: http.IncomingHttpHeaders): Promise<{ status: number; body: unknown; type?: string }> {
    const p = url.pathname, who = claims(token), body = () => (raw.length ? JSON.parse(raw.toString()) : {});
    // ── Auth ──
    if (p === '/auth/v1/signup') {
      const b = body();
      if ((await db.query('select 1 from auth.users where email = lower($1)', [b.email])).rows.length) return json(422, { error_code: 'user_already_exists' });
      const u = (await db.query<{ id: string; email: string }>("insert into auth.users (email, encrypted_password, raw_user_meta_data) values (lower($1), extensions.crypt($2, extensions.gen_salt('bf', 4)), $3) returning id, email", [b.email, b.password, b.data ?? {}])).rows[0];
      return json(200, await open(u));
    }
    if (p === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
      const b = body(), u = await checkPassword(b.email, b.password);
      return u ? json(200, await open(u)) : json(400, { error_code: 'invalid_credentials' });
    }
    if (p === '/auth/v1/token') {
      const old = body().refresh_token, sid = refresh.get(old);
      const u = (await db.query<{ id: string; email: string }>('select u.id, u.email from auth.sessions s join auth.users u on u.id = s.user_id where s.id = $1', [sid ?? null])).rows[0];
      if (!u) return json(400, { error_code: 'refresh_token_not_found' });
      refresh.delete(old); const r = crypto.randomUUID(); refresh.set(r, sid!);
      return json(200, { access_token: Buffer.from(JSON.stringify({ sub: u.id, session_id: sid })).toString('base64url'), refresh_token: r, expires_in: 3600, user: u });
    }
    if (p === '/auth/v1/logout' && who) {
      const others = url.searchParams.get('scope') === 'others';
      await db.query(`delete from auth.sessions where user_id = $1 and id ${others ? '<>' : '='} $2`, [who.sub, who.session_id]);
      return json(204, null);
    }
    if (p === '/auth/v1/user' && method === 'PUT' && who) {
      await db.query("update auth.users set encrypted_password = extensions.crypt($2, extensions.gen_salt('bf', 4)) where id = $1", [who.sub, body().password]);
      return json(200, {});
    }
    // ── Data API ──
    if (p === '/rest/v1/rpc/autec_api') {
      const b = body();
      try { return json(200, (await as(who, 'select public.autec_api($1, $2) r', [b.op, b.args ?? {}], headers))[0].r); }
      catch (e: any) { return json(/^PT\d{3}$/.test(e.code) ? Number(e.code.slice(2)) : 400, { code: e.code, message: e.message }); }
    }
    // ── Storage ──
    const obj = p.match(/^\/storage\/v1\/object(\/authenticated)?\/autec-docs(?:\/(.+))?$/);
    if (obj) {
      const name = obj[2] && decodeURIComponent(obj[2]);
      try {
        if (method === 'GET') {
          const ok = await as(who, "select 1 from storage.objects where bucket_id = 'autec-docs' and name = $1", [name]);
          return ok.length ? { status: 200, body: blobs.get(name!)!.body, type: blobs.get(name!)!.type } : json(400, { error: 'not_found' });
        }
        if (method === 'POST') {
          const type = String(headers['content-type']);
          await as(who, `insert into storage.objects (bucket_id, name, metadata) values ('autec-docs', $1, $2)
            on conflict (bucket_id, name) do update set metadata = excluded.metadata returning id`, [name, { size: raw.length, mimetype: type }]);
          blobs.set(name!, { type, body: raw });
          return json(200, { Key: name });
        }
        if (method === 'DELETE') {
          const gone = await as<{ name: string }>(who, "delete from storage.objects where bucket_id = 'autec-docs' and name = any($1) returning name", [body().prefixes]);
          gone.forEach((g) => blobs.delete(g.name));
          return json(200, gone);
        }
      } catch (e: any) { return json(e.code === '42501' ? 403 : 400, { error: e.message }); }
    }
    return json(404, { error: 'rota desconhecida' });
  }

  const rpc = async (s: Session | null, op: string, args: object = {}, headers: http.IncomingHttpHeaders = {}) => {
    const r = await handle('POST', new URL('http://x/rest/v1/rpc/autec_api'), s?.access_token, Buffer.from(JSON.stringify({ op, args })), headers);
    if (r.status !== 200) throw Object.assign(new Error((r.body as any).message), { status: r.status });
    return r.body as any;
  };
  const call = (s: Session | null, method: string, p: string, body?: unknown, type = 'application/json') =>
    handle(method, new URL('http://x' + p), s?.access_token, Buffer.isBuffer(body) ? body : Buffer.from(body ? JSON.stringify(body) : ''), { 'content-type': type });
  return { db, as, claims, handle, rpc, call, blobs };
}

/** Site + Supabase de mentira na mesma porta. */
export async function serve(port: number) {
  const sb = await createFakeSupabase(), web = path.join(root, 'frontend');
  const sec = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8')).headers[0].headers.map((h: any) => [h.key, h.value]));
  const mime: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url!, `http://localhost:${port}`);
      if (/^\/(auth|rest|storage)\/v1\//.test(url.pathname)) {
        const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
        const r = await sb.handle(req.method!, url, req.headers.authorization?.replace('Bearer ', ''), Buffer.concat(chunks), req.headers);
        res.writeHead(r.status, { 'content-type': r.type ?? 'application/json' });
        return res.end(r.status === 204 ? undefined : Buffer.isBuffer(r.body) ? r.body : JSON.stringify(r.body));
      }
      const file = path.join(web, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
      if (!file.startsWith(web + path.sep) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
      let out = fs.readFileSync(file);
      if (url.pathname === '/js/config.js') out = Buffer.concat([out, Buffer.from(`\nwindow.AUTEC_SUPABASE = { url: location.origin, key: 'teste' };\n`)]);
      res.writeHead(200, { 'content-type': mime[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store', ...sec });
      res.end(out);
    } catch (e) { res.writeHead(500); res.end(String(e)); }
  }).listen(port, '127.0.0.1', () => console.log(`Autec com Supabase de teste em http://localhost:${port}`));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await serve(Number(process.argv[2] ?? 5190));
