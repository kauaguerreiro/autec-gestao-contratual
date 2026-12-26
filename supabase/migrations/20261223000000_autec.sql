-- Autec no Supabase: contas, espaços (contratos), auditoria e arquivos.
--
-- Como a segurança funciona:
--  * As tabelas ficam no esquema "autec", que NÃO é exposto na API. Ninguém lê nem grava nelas direto.
--  * O site chama uma única função, public.autec_api(op, args). Ela confere a sessão, se a conta está
--    ativa e aprovada, e o papel da pessoa no espaço antes de cada operação.
--  * Os arquivos ficam num bucket privado; as políticas usam o mesmo controle de papéis.
--  * A primeira conta criada vira administradora. As demais entram direto
--    (para exigir aprovação: update autec.settings set require_approval = true).

create schema if not exists autec;
revoke all on schema autec from public;

create table autec.settings (
  id boolean primary key default true check (id),
  allow_signup boolean not null default true,
  require_approval boolean not null default false,
  allowed_domains text[] not null default '{}',
  terms_version text not null default '2026-12',
  -- limites do plano grátis, com folga: ao chegar neles, o Autec recusa arquivos novos
  max_files_bytes bigint not null default 1000000000,
  max_db_bytes bigint not null default 450000000,
  notice_token_hash text -- chave da automação de avisos (n8n): só o resumo SHA-256 fica guardado
);
insert into autec.settings default values;

create table autec.profiles (
  id bigint generated always as identity primary key,
  uid uuid not null unique references auth.users (id) on delete restrict,
  name text not null,
  email text not null unique,
  role text not null default 'user' check (role in ('admin', 'user')),
  active boolean not null default true,
  pending boolean not null default false,
  created_at timestamptz not null default now(),
  last_login_at timestamptz,
  terms_version text,
  terms_accepted_at timestamptz,
  -- resumo por e-mail: só quem ligou recebe, e só os contratos de quem ligou saem do banco
  notice_email boolean not null default false,
  notice_days int not null default 30 check (notice_days between 1 and 365),
  notice_frequency text not null default 'weekly' check (notice_frequency in ('daily', 'weekly'))
);

create table autec.spaces (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('personal', 'shared')),
  owner_id bigint not null references autec.profiles (id),
  name text,
  data jsonb not null default '{"folders":[],"files":{"root":[]},"alerts":{},"sheets":{},"vendors":{}}',
  rev bigint not null default 0,
  updated_at timestamptz not null default now()
);
create unique index spaces_one_personal on autec.spaces (owner_id) where kind = 'personal';
create index spaces_owner on autec.spaces (owner_id);

create table autec.space_members (
  space_id bigint not null references autec.spaces (id) on delete cascade,
  user_id bigint not null references autec.profiles (id),
  role text not null check (role in ('owner', 'editor', 'viewer')),
  added_at timestamptz not null default now(),
  primary key (space_id, user_id)
);
create index space_members_user on autec.space_members (user_id);

-- documento -> espaço. removed_at: saiu do contrato e o arquivo ainda precisa ser apagado do Storage.
create table autec.space_documents (
  document_id text primary key check (document_id ~ '^[A-Za-z0-9_.-]{1,120}$'),
  space_id bigint not null references autec.spaces (id) on delete cascade,
  removed_at timestamptz
);
create index space_documents_space on autec.space_documents (space_id);

-- texto dos documentos, para a busca (lido uma vez no navegador de quem enviou)
create table autec.document_texts (
  document_id text primary key references autec.space_documents (document_id) on delete cascade,
  sig text not null check (length(sig) <= 200),
  body text not null check (length(body) <= 600000)
);

create table autec.audit_log (
  id bigint generated always as identity primary key,
  user_id bigint references autec.profiles (id),
  action text not null,
  detail jsonb,
  at timestamptz not null default now()
);
create index audit_log_user on autec.audit_log (user_id);

-- defesa em profundidade: mesmo que o esquema seja exposto por engano, nenhuma linha aparece
alter table autec.settings enable row level security;
alter table autec.profiles enable row level security;
alter table autec.spaces enable row level security;
alter table autec.space_members enable row level security;
alter table autec.space_documents enable row level security;
alter table autec.document_texts enable row level security;
alter table autec.audit_log enable row level security;

-- ── auxiliares ──────────────────────────────────────────────

create function autec.fail(status int, msg text) returns void
language plpgsql set search_path = '' as $$
begin
  -- o PostgREST transforma o código PTxxx no status HTTP xxx
  raise exception using errcode = 'PT' || status, message = msg;
end $$;

create function autec.log(who bigint, what text, info jsonb default null) returns void
language sql set search_path = '' as $$
  insert into autec.audit_log (user_id, action, detail) values (who, what, info);
$$;

/* A sessão ainda existe? "Sair de todos os aparelhos" e a troca de senha pelo administrador valem na hora. */
create function autec.session_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (
    select 1 from auth.sessions s
    where s.id = nullif(auth.jwt() ->> 'session_id', '')::uuid and s.user_id = auth.uid());
$$;

create function autec.user_json(p autec.profiles) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id, 'name', p.name, 'email', p.email, 'role', p.role, 'active', p.active, 'pending', p.pending,
    'initials', coalesce(nullif(upper(left(split_part(p.name, ' ', 1), 1) || left(split_part(p.name, ' ', 2), 1)), ''), '?'),
    -- no horário de Brasília: a tela mostra só o dia
    'createdAt', p.created_at at time zone 'America/Sao_Paulo', 'lastLoginAt', p.last_login_at at time zone 'America/Sao_Paulo',
    'termsVersion', p.terms_version, 'termsCurrent', (select terms_version from autec.settings));
$$;

create function autec.me() returns autec.profiles
language plpgsql stable set search_path = '' as $$
declare p autec.profiles;
begin
  if not autec.session_ok() then perform autec.fail(401, 'Sessão expirada. Entre novamente.'); end if;
  select * into p from autec.profiles where uid = auth.uid();
  if p.id is null or not p.active or p.pending then perform autec.fail(401, 'Sessão encerrada. Entre novamente.'); end if;
  return p;
end $$;

/* Entrada: cria o perfil no primeiro acesso e diz se a conta pode usar o Autec. */
create function autec.enter(args jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare p autec.profiles; u record; cfg autec.settings; is_first boolean;
begin
  if not autec.session_ok() then perform autec.fail(401, 'Sessão expirada. Entre novamente.'); end if;
  select * into p from autec.profiles where uid = auth.uid();
  if p.id is null then
    -- um cadastro por vez: só uma conta pode ser a primeira
    perform pg_advisory_xact_lock(hashtext('autec.enter'));
    select * into p from autec.profiles where uid = auth.uid();
  end if;
  if p.id is null then
    select lower(email) as email, raw_user_meta_data as meta into u from auth.users where id = auth.uid();
    if coalesce(u.email, '') = '' then perform autec.fail(400, 'A conta não informou um e-mail'); end if;
    select * into cfg from autec.settings;
    is_first := not exists (select 1 from autec.profiles);
    if not is_first and not cfg.allow_signup then perform autec.fail(403, 'Cadastro desativado. Peça acesso ao administrador.'); end if;
    if cardinality(cfg.allowed_domains) > 0 and not (split_part(u.email, '@', 2) = any (cfg.allowed_domains)) then
      perform autec.fail(403, 'Use seu e-mail corporativo'); end if;
    insert into autec.profiles (uid, name, email, role, pending, terms_version, terms_accepted_at)
    values (auth.uid(), left(coalesce(nullif(trim(u.meta ->> 'name'), ''), split_part(u.email, '@', 1)), 120), u.email,
      case when is_first then 'admin' else 'user' end, not is_first and cfg.require_approval,
      case when (args ->> 'terms')::boolean then cfg.terms_version end, case when (args ->> 'terms')::boolean then now() end)
    returning * into p;
    perform autec.log(p.id, 'auth.register', jsonb_build_object('role', p.role, 'pending', p.pending));
  end if;
  if p.pending and p.active then return jsonb_build_object('pending', true, 'user', jsonb_build_object('name', p.name)); end if;
  if not p.active then perform autec.fail(403, 'Seu acesso está desativado. Fale com o administrador.'); end if;
  if (args ->> 'login')::boolean then
    update autec.profiles set last_login_at = now() where id = p.id returning * into p;
    perform autec.log(p.id, 'auth.login');
  end if;
  return jsonb_build_object('user', autec.user_json(p));
end $$;

create function autec.usage() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'files', (select coalesce(sum((o.metadata ->> 'size')::bigint), 0) from storage.objects o where o.bucket_id = 'autec-docs'), 'filesMax', c.max_files_bytes,
    'db', pg_catalog.pg_database_size(pg_catalog.current_database()), 'dbMax', c.max_db_bytes)
  from autec.settings c;
$$;

/* Confere o papel no espaço. Quem não é membro recebe 404 (nem a existência é revelada). */
create function autec.need(who bigint, sid bigint, level text) returns autec.spaces
language plpgsql set search_path = '' as $$
declare s autec.spaces; r text;
begin
  select role into r from autec.space_members where space_id = sid and user_id = who;
  if r is null then perform autec.fail(404, 'Espaço não encontrado'); end if;
  if level = 'owner' and r <> 'owner' then perform autec.fail(403, 'Só o dono da pasta pode fazer isso'); end if;
  if level = 'edit' and r = 'viewer' then perform autec.fail(403, 'Você tem acesso somente para leitura nesta pasta'); end if;
  if level = 'read' then select * into s from autec.spaces where id = sid;
  else select * into s from autec.spaces where id = sid for update; end if;
  return s;
end $$;

create function autec.doc_ids(d jsonb) returns setof text
language sql immutable set search_path = '' as $$
  select f.value ->> 'id' from jsonb_each(coalesce(d -> 'files', '{}')) k, jsonb_array_elements(k.value) f;
$$;

/* Confere e limpa o conteúdo recebido do site. */
create function autec.clean(d jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare k text; n int; u int;
begin
  if jsonb_typeof(d) is distinct from 'object' or jsonb_typeof(d -> 'folders') is distinct from 'array'
     or jsonb_typeof(d -> 'files') is distinct from 'object' then perform autec.fail(400, 'Conteúdo inválido'); end if;
  foreach k in array array['alerts', 'sheets', 'vendors'] loop
    if d ? k and jsonb_typeof(d -> k) <> 'object' then perform autec.fail(400, 'Conteúdo inválido'); end if;
  end loop;
  if exists (select 1 from jsonb_each(d -> 'files') f where jsonb_typeof(f.value) <> 'array') then perform autec.fail(400, 'Conteúdo inválido'); end if;
  if length(d::text) > 20000000 then perform autec.fail(413, 'Espaço grande demais para salvar'); end if;
  if exists (select 1 from autec.doc_ids(d) i where i is null or i !~ '^[A-Za-z0-9_.-]{1,120}$') then perform autec.fail(400, 'Documento inválido'); end if;
  select count(*), count(distinct i) into n, u from autec.doc_ids(d) i;
  if n <> u then perform autec.fail(400, 'Documento repetido'); end if;
  return jsonb_build_object('folders', d -> 'folders', 'files', d -> 'files', 'alerts', coalesce(d -> 'alerts', '{}'),
    'sheets', coalesce(d -> 'sheets', '{}'), 'vendors', coalesce(d -> 'vendors', '{}'));
end $$;

create function autec.members_json(sid bigint) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('userId', p.id, 'name', p.name, 'email', p.email, 'role', m.role, 'active', p.active, 'addedAt', m.added_at)
    order by case m.role when 'owner' then 0 when 'editor' then 1 else 2 end, p.name), '[]')
  from autec.space_members m join autec.profiles p on p.id = m.user_id where m.space_id = sid;
$$;

-- ── operações ───────────────────────────────────────────────

create function autec.list_spaces(p autec.profiles) returns jsonb
language plpgsql set search_path = '' as $$
declare sid bigint;
begin
  if not exists (select 1 from autec.spaces where owner_id = p.id and kind = 'personal') then
    insert into autec.spaces (kind, owner_id) values ('personal', p.id) on conflict do nothing returning id into sid;
    if sid is not null then insert into autec.space_members (space_id, user_id, role) values (sid, p.id, 'owner'); end if;
  end if;
  return jsonb_build_object(
    'spaces', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'kind', s.kind, 'name', s.name, 'role', m.role, 'rev', s.rev, 'data', s.data,
        'owner', jsonb_build_object('id', o.id, 'name', o.name)) order by s.kind, s.id), '[]')
      from autec.space_members m join autec.spaces s on s.id = m.space_id join autec.profiles o on o.id = s.owner_id where m.user_id = p.id),
    'trash', (select coalesce(jsonb_agg(d.document_id), '[]') from autec.space_documents d
      join autec.space_members m on m.space_id = d.space_id and m.user_id = p.id and m.role <> 'viewer' where d.removed_at is not null));
end $$;

create function autec.save_space(p autec.profiles, args jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare s autec.spaces; d jsonb; gone text[];
begin
  s := autec.need(p.id, (args ->> 'id')::bigint, 'edit');
  if s.rev <> coalesce((args ->> 'rev')::bigint, -1) then
    perform autec.fail(409, 'Esta pasta foi alterada por outra pessoa. Carregamos a versão mais recente.'); end if;
  d := autec.clean(args -> 'data');
  -- um documento de outro espaço não pode ser "puxado" para cá (isso daria acesso ao arquivo dele)
  if exists (select 1 from autec.space_documents x join autec.doc_ids(d) i on i = x.document_id where x.space_id <> s.id) then
    perform autec.fail(403, 'Um dos documentos pertence a outra pasta. Recarregue a página.'); end if;
  insert into autec.space_documents (document_id, space_id) select i, s.id from autec.doc_ids(d) i
    on conflict (document_id) do update set removed_at = null where autec.space_documents.removed_at is not null;
  with r as (update autec.space_documents x set removed_at = now()
    where x.space_id = s.id and x.removed_at is null
      and x.document_id in (select autec.doc_ids(s.data)) and x.document_id not in (select autec.doc_ids(d))
    returning x.document_id)
  select array_agg(document_id) into gone from r;
  update autec.spaces set data = d, rev = rev + 1, updated_at = now() where id = s.id;
  perform autec.log(p.id, 'space.save', jsonb_build_object('spaceId', s.id, 'rev', s.rev + 1, 'removed', coalesce(cardinality(gone), 0)));
  return jsonb_build_object('rev', s.rev + 1, 'removed', to_jsonb(coalesce(gone, '{}')));
end $$;

/* Transforma uma pasta em espaço compartilhado. O site manda a pasta já separada do resto; aqui se confere
   que nada some nem aparece: os documentos das duas partes têm de ser exatamente os que já estavam lá. */
create function autec.share_folder(p autec.profiles, args jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare s autec.spaces; rest jsonb; part jsonb; sid bigint;
begin
  s := autec.need(p.id, (args ->> 'from')::bigint, 'owner');
  if s.rev <> coalesce((args ->> 'rev')::bigint, -1) then perform autec.fail(409, 'A pasta foi alterada. Recarregue e tente de novo.'); end if;
  if length(trim(coalesce(args ->> 'name', ''))) not between 1 and 200 then perform autec.fail(400, 'Nome inválido'); end if;
  rest := autec.clean(args -> 'rest'); part := autec.clean(args -> 'part');
  if (select coalesce(array_agg(i order by i), '{}') from autec.doc_ids(s.data) i)
     is distinct from (select coalesce(array_agg(i order by i), '{}') from (select autec.doc_ids(rest) i union all select autec.doc_ids(part)) x) then
    perform autec.fail(409, 'A pasta foi alterada. Recarregue e tente de novo.'); end if;
  insert into autec.spaces (kind, owner_id, name, data, rev) values ('shared', p.id, trim(args ->> 'name'), part, 1) returning id into sid;
  insert into autec.space_members (space_id, user_id, role) values (sid, p.id, 'owner');
  update autec.space_documents set space_id = sid where space_id = s.id and document_id in (select autec.doc_ids(part));
  update autec.spaces set data = rest, rev = rev + 1, updated_at = now() where id = s.id;
  perform autec.log(p.id, 'space.share', jsonb_build_object('spaceId', sid));
  return jsonb_build_object('spaceId', sid, 'sourceRev', s.rev + 1);
end $$;

create function autec.delete_space(p autec.profiles, sid bigint) returns jsonb
language plpgsql set search_path = '' as $$
declare s autec.spaces; mine bigint; gone text[];
begin
  s := autec.need(p.id, sid, 'owner');
  if s.kind <> 'shared' then perform autec.fail(400, 'O espaço pessoal não pode ser excluído'); end if;
  -- os arquivos vão para a lixeira do dono, que o site esvazia em seguida
  select id into mine from autec.spaces where owner_id = p.id and kind = 'personal';
  if mine is null then perform autec.fail(409, 'Recarregue a página e tente de novo.'); end if;
  with r as (update autec.space_documents set space_id = mine, removed_at = now() where space_id = sid returning document_id)
  select array_agg(document_id) into gone from r;
  delete from autec.spaces where id = sid;
  perform autec.log(p.id, 'space.delete', jsonb_build_object('spaceId', sid));
  return jsonb_build_object('removed', to_jsonb(coalesce(gone, '{}')));
end $$;

create function autec.member_op(p autec.profiles, op text, args jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare s autec.spaces; t autec.profiles; sid bigint := (args ->> 'id')::bigint; r text := args ->> 'role'; cur text; self boolean;
begin
  self := op = 'member.remove' and (args ->> 'userId')::bigint = p.id;
  s := autec.need(p.id, sid, case when op = 'members' or self then 'read' else 'owner' end);
  if op = 'members' then return jsonb_build_object('members', autec.members_json(sid)); end if;
  if op in ('member.add', 'member.role') and coalesce(r, '') not in ('editor', 'viewer') then perform autec.fail(400, 'Papel inválido'); end if;
  if op = 'member.add' then
    if s.kind <> 'shared' then perform autec.fail(400, 'Compartilhe uma pasta para adicionar pessoas'); end if;
    select * into t from autec.profiles where email = lower(trim(args ->> 'email')) and active and not pending;
    if t.id is null then perform autec.fail(404, 'Não encontramos uma conta ativa com este e-mail na organização'); end if;
    if t.id = p.id then perform autec.fail(400, 'Você já é o dono desta pasta'); end if;
    insert into autec.space_members (space_id, user_id, role) values (sid, t.id, r) on conflict (space_id, user_id) do update set role = excluded.role;
  else
    select m.role into cur from autec.space_members m where m.space_id = sid and m.user_id = (args ->> 'userId')::bigint;
    if cur is null then perform autec.fail(404, 'Membro não encontrado'); end if;
    if cur = 'owner' then perform autec.fail(400, 'O acesso do dono não pode ser alterado'); end if;
    if op = 'member.role' then update autec.space_members set role = r where space_id = sid and user_id = (args ->> 'userId')::bigint;
    else delete from autec.space_members where space_id = sid and user_id = (args ->> 'userId')::bigint; end if;
  end if;
  perform autec.log(p.id, case when self then 'member.leave' else op end,
    jsonb_build_object('spaceId', sid, 'userId', coalesce(t.id, (args ->> 'userId')::bigint), 'role', r));
  return jsonb_build_object('members', case when self then '[]'::jsonb else autec.members_json(sid) end);
end $$;

create function autec.admin_op(p autec.profiles, op text, args jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare t autec.profiles; x autec.profiles; pw text := args ->> 'password'; s record; n int := 0;
begin
  if p.role <> 'admin' then perform autec.fail(403, 'Só administradores podem fazer isso'); end if;
  if op = 'users' then
    return jsonb_build_object('users', (select coalesce(jsonb_agg(autec.user_json(u) order by u.pending desc, u.name), '[]') from autec.profiles u));
  elsif op = 'audit' then
    return jsonb_build_object('entries', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'action', a.action, 'detail', a.detail,
        'at', to_char(a.at at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'), 'user', a.name) order by a.id desc), '[]')
      from (select l.*, u.name from autec.audit_log l left join autec.profiles u on u.id = l.user_id
        order by l.id desc limit least(greatest(coalesce((args ->> 'limit')::int, 100), 1), 500)) a));
  end if;
  select * into t from autec.profiles where id = (args ->> 'id')::bigint for update;
  if t.id is null then perform autec.fail(404, 'Usuário não encontrado'); end if;
  if op = 'user.approve' then
    if not t.pending then perform autec.fail(400, 'Esta conta já foi aprovada'); end if;
    update autec.profiles set pending = false, active = true where id = t.id;
  elsif op = 'user.update' then
    if t.id = p.id and (args ->> 'role' = 'user' or args ->> 'active' = 'false') then
      perform autec.fail(400, 'Você não pode remover seu próprio acesso de administrador'); end if;
    update autec.profiles set role = coalesce(args ->> 'role', role), active = coalesce((args ->> 'active')::boolean, active) where id = t.id;
  elsif op = 'user.password' then
    if length(coalesce(pw, '')) not between 10 and 72 or pw !~ '[A-Za-z]' or pw !~ '[0-9]' then
      perform autec.fail(400, 'Use de 10 a 72 caracteres, com letras e números'); end if;
    update auth.users set encrypted_password = extensions.crypt(pw, extensions.gen_salt('bf', 10)), updated_at = now() where id = t.uid;
    delete from auth.sessions where user_id = t.uid;
    op := 'auth.password_reset';
  elsif op = 'user.transfer' then
    select * into x from autec.profiles where id = (args ->> 'to')::bigint;
    if t.active and not t.pending then perform autec.fail(400, 'Desative a conta antes de transferir os arquivos dela'); end if;
    if x.id is null or not x.active or x.pending or x.id = t.id then perform autec.fail(400, 'Escolha uma conta ativa para receber os arquivos'); end if;
    for s in select id, kind from autec.spaces where owner_id = t.id for update loop
      update autec.spaces set owner_id = x.id, kind = 'shared', name = case when s.kind = 'personal' then left('Arquivos de ' || t.name, 200) else name end where id = s.id;
      delete from autec.space_members where space_id = s.id and user_id = t.id;
      insert into autec.space_members (space_id, user_id, role) values (s.id, x.id, 'owner') on conflict (space_id, user_id) do update set role = 'owner';
      n := n + 1;
    end loop;
  else perform autec.fail(404, 'Operação desconhecida'); end if;
  -- a senha nunca vai para o registro
  perform autec.log(p.id, op, jsonb_strip_nulls((args - 'password') || jsonb_build_object('id', t.id)));
  return jsonb_build_object('spaces', n);
end $$;

/* Avisos de vencimento por e-mail (enviados por uma automação externa, com chave própria). */
create function autec.notice_prefs(p autec.profiles) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('email', p.notice_email, 'days', p.notice_days, 'frequency', p.notice_frequency, 'to', p.email,
    'webhook', null, 'calendarUrl', null, 'mailConfigured', (select notice_token_hash is not null from autec.settings));
$$;

create function autec.notice_op(p autec.profiles, op text, args jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare k text;
begin
  if op = 'notices.save' then
    if coalesce((args ->> 'days')::int, 30) not between 1 and 365 or coalesce(args ->> 'frequency', 'daily') not in ('daily', 'weekly') then
      perform autec.fail(400, 'Opção inválida'); end if;
    update autec.profiles set notice_email = coalesce((args ->> 'email')::boolean, notice_email), notice_days = coalesce((args ->> 'days')::int, notice_days),
      notice_frequency = coalesce(args ->> 'frequency', notice_frequency) where id = p.id returning * into p;
  elsif op = 'notices.token' then
    if p.role <> 'admin' then perform autec.fail(403, 'Só administradores podem fazer isso'); end if;
    k := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    update autec.settings set notice_token_hash = encode(sha256(convert_to(k, 'utf8')), 'hex');
    perform autec.log(p.id, op);
    return jsonb_build_object('token', k);
  elsif op = 'notices.off' then
    if p.role <> 'admin' then perform autec.fail(403, 'Só administradores podem fazer isso'); end if;
    update autec.settings set notice_token_hash = null;
    perform autec.log(p.id, op);
  end if;
  return autec.notice_prefs(p);
end $$;

/* O que avisar hoje, por pessoa. A chave vem no cabeçalho x-autec-token e não serve para mais nada. */
create function autec.notices_due(args jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare k text := coalesce(nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-autec-token', '');
  today date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if not exists (select 1 from autec.settings where notice_token_hash = encode(sha256(convert_to(k, 'utf8')), 'hex')) then
    perform autec.fail(401, 'Chave da automação inválida'); end if;
  return jsonb_build_object('today', today, 'people', (
    with who as (
      select * from autec.profiles where active and not pending and notice_email
        and (notice_frequency = 'daily' or extract(isodow from today) = 1 or (args ->> 'force')::boolean)
    ), docs as (
      select w.id as who, coalesce(s.name, 'Meus contratos') as space, f.value as d
      from who w join autec.space_members m on m.user_id = w.id join autec.spaces s on s.id = m.space_id,
        jsonb_each(s.data -> 'files') k, jsonb_array_elements(k.value) f
    ), ends as (
      -- vale o maior término entre o contrato e os aditivos; com distrato, está encerrado
      select r.who, r.space, r.d ->> 'name' as name, r.d ->> 'object' as object,
        greatest(r.d ->> 'endDate', max(c.d ->> 'endDate') filter (where c.d ->> 'contractType' = 'Aditivo' and c.d ->> 'endDate' ~ '^\d{4}-\d\d-\d\d$')) as "end"
      from docs r left join docs c on c.who = r.who and c.d ->> 'parentId' = r.d ->> 'id'
      where coalesce(r.d ->> 'parentId', '') = '' and coalesce(r.d ->> 'contractType', '') <> 'Distrato'
      group by r.who, r.space, r.d
      having not coalesce(bool_or(c.d ->> 'contractType' = 'Distrato'), false)
    )
    select coalesce(jsonb_agg(jsonb_build_object('name', w.name, 'email', w.email, 'days', w.notice_days, 'items', i.items) order by w.id), '[]')
    from who w join lateral (
      select jsonb_agg(jsonb_build_object('name', e.name, 'object', e.object, 'space', e.space, 'end', e."end") order by e."end", e.name) as items
      from ends e where e.who = w.id and e."end" ~ '^\d{4}-\d\d-\d\d$' and e."end" <= (today + w.notice_days)::text
    ) i on i.items is not null));
end $$;

create function autec.dispatch(op text, args jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p autec.profiles; s autec.spaces; q text; owner_space bigint; use jsonb;
begin
  if op = 'config' then
    return (select jsonb_build_object('ok', true, 'signup', allow_signup, 'approval', require_approval, 'domains', to_jsonb(allowed_domains)) from autec.settings);
  end if;
  if op = 'enter' then return autec.enter(args); end if;
  if op = 'notices.due' then return autec.notices_due(args); end if;
  p := autec.me();
  case op
    when 'terms' then
      update autec.profiles set terms_version = (select terms_version from autec.settings), terms_accepted_at = now() where id = p.id;
      perform autec.log(p.id, 'auth.terms_accepted');
    when 'password.changed' then perform autec.log(p.id, 'auth.password_changed');
    when 'logout.all' then
      perform autec.log(p.id, 'auth.logout_all');
      delete from auth.sessions where user_id = p.uid;
    when 'spaces' then return autec.list_spaces(p);
    when 'space.save' then return autec.save_space(p, args);
    when 'space.share' then return autec.share_folder(p, args);
    when 'space.delete' then return autec.delete_space(p, (args ->> 'id')::bigint);
    when 'space.rename' then
      s := autec.need(p.id, (args ->> 'id')::bigint, 'owner');
      if s.kind <> 'shared' or length(trim(coalesce(args ->> 'name', ''))) not between 1 and 200 then perform autec.fail(400, 'Nome inválido'); end if;
      update autec.spaces set name = trim(args ->> 'name') where id = s.id;
      perform autec.log(p.id, op, jsonb_build_object('spaceId', s.id));
    when 'members', 'member.add', 'member.role', 'member.remove' then return autec.member_op(p, op, args);
    when 'directory' then
      q := lower(trim(coalesce(args ->> 'q', '')));
      if length(q) < 3 then return '{"users":[]}'; end if;
      return jsonb_build_object('users', (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name, 'email', u.email)), '[]')
        from (select * from autec.profiles u where u.active and not u.pending and u.id <> p.id
          and (strpos(u.email, q) > 0 or strpos(lower(u.name), q) > 0) order by u.name limit 8) u));
    when 'file.claim' then -- antes de enviar: reserva o documento para o espaço
      s := autec.need(p.id, (args ->> 'id')::bigint, 'edit');
      if coalesce(args ->> 'doc', '') !~ '^[A-Za-z0-9_.-]{1,120}$' then perform autec.fail(400, 'Identificador de documento inválido'); end if;
      use := autec.usage();
      if (use ->> 'files')::bigint >= (use ->> 'filesMax')::bigint or (use ->> 'db')::bigint >= (use ->> 'dbMax')::bigint then
        perform autec.fail(507, 'O espaço do plano grátis acabou. Fale com o administrador.'); end if;
      insert into autec.space_documents (document_id, space_id) values (args ->> 'doc', s.id) on conflict do nothing;
      select space_id into owner_space from autec.space_documents where document_id = args ->> 'doc';
      if owner_space <> s.id then perform autec.fail(403, 'Este documento pertence a outra pasta'); end if;
      update autec.space_documents set removed_at = null where document_id = args ->> 'doc' and removed_at is not null;
      perform autec.log(p.id, 'file.upload', jsonb_build_object('spaceId', s.id, 'documentId', args ->> 'doc'));
    when 'file.view' then
      if not autec.file_ok(args ->> 'doc', 'read') then perform autec.fail(404, 'Arquivo não encontrado'); end if;
      perform autec.log(p.id, op, jsonb_build_object('documentId', args ->> 'doc'));
    when 'file.purged' then -- o arquivo já saiu do Storage: esquece o documento
      delete from autec.space_documents d where d.removed_at is not null and d.document_id in (select jsonb_array_elements_text(args -> 'docs'))
        and exists (select 1 from autec.space_members m where m.space_id = d.space_id and m.user_id = p.id and m.role <> 'viewer')
        and not exists (select 1 from storage.objects o where o.bucket_id = 'autec-docs' and o.name = d.document_id);
    when 'text.get' then
      return jsonb_build_object('texts', (select coalesce(jsonb_object_agg(t.document_id, jsonb_build_object('sig', t.sig, 'text', t.body)), '{}')
        from autec.document_texts t where t.document_id in (select jsonb_array_elements_text(args -> 'docs')) and autec.file_ok(t.document_id, 'read')));
    when 'text.put' then
      if not autec.file_ok(args ->> 'doc', 'edit') then perform autec.fail(404, 'Arquivo não encontrado'); end if;
      insert into autec.document_texts (document_id, sig, body) values (args ->> 'doc', args ->> 'sig', args ->> 'text')
        on conflict (document_id) do update set sig = excluded.sig, body = excluded.body;
    when 'notices.get', 'notices.save', 'notices.token', 'notices.off' then return autec.notice_op(p, op, args);
    when 'usage' then
      if p.role <> 'admin' then perform autec.fail(403, 'Só administradores podem fazer isso'); end if;
      return autec.usage();
    when 'export' then
      perform autec.log(p.id, 'data.export');
      return jsonb_build_object('generatedAt', now(), 'account', autec.user_json(p),
        'spaces', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', x.id, 'kind', x.kind, 'name', x.name, 'role', m.role,
            'content', case when m.role = 'owner' then x.data end))), '[]')
          from autec.space_members m join autec.spaces x on x.id = m.space_id where m.user_id = p.id),
        'activity', (select coalesce(jsonb_agg(jsonb_build_object('action', a.action, 'detail', a.detail, 'at', a.at)), '[]')
          from (select * from autec.audit_log where user_id = p.id order by id desc limit 500) a));
    when 'users', 'audit', 'user.approve', 'user.update', 'user.password', 'user.transfer' then return autec.admin_op(p, op, args);
    else perform autec.fail(404, 'Operação desconhecida');
  end case;
  return '{"ok":true}';
end $$;

/* Usada pelas políticas do Storage: a pessoa pode ler/alterar este arquivo? */
create function autec.file_ok(doc text, level text) returns boolean
language sql stable security definer set search_path = '' as $$
  select autec.session_ok() and exists (
    select 1 from autec.space_documents d
    join autec.space_members m on m.space_id = d.space_id
    join autec.profiles p on p.id = m.user_id
    where d.document_id = doc and p.uid = auth.uid() and p.active and not p.pending
      and (m.role <> 'viewer' or (level = 'read' and d.removed_at is null))
      and (level <> 'delete' or d.removed_at is not null));
$$;

-- ── porta de entrada ────────────────────────────────────────
create function public.autec_api(op text, args jsonb default '{}') returns jsonb
language sql volatile security invoker set search_path = '' as $$ select autec.dispatch(op, coalesce(args, '{}')); $$;

revoke all on all functions in schema autec from public;
revoke all on function public.autec_api(text, jsonb) from public;
grant usage on schema autec to anon, authenticated;
grant execute on function autec.dispatch(text, jsonb) to anon, authenticated;
grant execute on function autec.file_ok(text, text) to authenticated;
grant execute on function public.autec_api(text, jsonb) to anon, authenticated;

-- ── arquivos (bucket privado, até 50 MB: limite do plano grátis) ──
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('autec-docs', 'autec-docs', false, 52428800,
  array['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do nothing;

create policy "autec: ler" on storage.objects for select to authenticated
  using (bucket_id = 'autec-docs' and autec.file_ok(name, 'read'));
create policy "autec: enviar" on storage.objects for insert to authenticated
  with check (bucket_id = 'autec-docs' and autec.file_ok(name, 'edit'));
create policy "autec: substituir" on storage.objects for update to authenticated
  using (bucket_id = 'autec-docs' and autec.file_ok(name, 'edit'))
  with check (bucket_id = 'autec-docs' and autec.file_ok(name, 'edit'));
create policy "autec: apagar" on storage.objects for delete to authenticated
  using (bucket_id = 'autec-docs' and autec.file_ok(name, 'delete'));
