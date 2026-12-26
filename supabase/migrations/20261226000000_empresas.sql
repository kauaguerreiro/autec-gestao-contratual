-- Várias empresas no mesmo Autec, sem uma enxergar a outra.
--
--  * Cada conta pertence a uma única empresa. Quem cria a empresa vira o administrador dela.
--  * Os colegas entram por convite: um link com chave própria, que só serve para o e-mail convidado.
--  * A separação não depende só das funções: chaves estrangeiras compostas (id + empresa) impedem o banco
--    de aceitar um espaço, ou alguém dentro de um espaço, de outra empresa.
--  * Suspender uma empresa: update autec.companies set active = false where id = …;
--  * Fechar a criação de novas empresas (convites continuam valendo): update autec.settings set allow_signup = false;

create table autec.companies (
  id bigint generated always as identity primary key,
  name text not null check (length(trim(name)) between 1 and 120),
  active boolean not null default true,
  max_files_bytes bigint check (max_files_bytes > 0), -- limite do plano contratado; vazio = só o limite geral
  notice_token_hash text unique, -- chave da automação de avisos (n8n): só o resumo SHA-256 fica guardado
  created_at timestamptz not null default now()
);

create table autec.invites (
  id bigint generated always as identity primary key,
  company_id bigint not null references autec.companies (id) on delete cascade,
  email text not null check (email = lower(email) and length(email) <= 254),
  role text not null check (role in ('admin', 'user')),
  token_hash text not null unique,
  created_by bigint references autec.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  unique (company_id, email)
);
create index invites_created_by on autec.invites (created_by);

alter table autec.companies enable row level security;
alter table autec.invites enable row level security;

-- ── o que já existe passa a ser da primeira empresa ─────────
alter table autec.profiles add column company_id bigint references autec.companies (id);
alter table autec.spaces add column company_id bigint;
alter table autec.space_members add column company_id bigint;
alter table autec.audit_log add column company_id bigint references autec.companies (id) on delete cascade;

do $$
declare c bigint;
begin
  if exists (select 1 from autec.profiles) then
    insert into autec.companies (name, notice_token_hash) select 'Minha empresa', notice_token_hash from autec.settings returning id into c;
    -- contas que esperavam aprovação ficam desativadas: o administrador decide se reativa
    update autec.profiles set company_id = c, active = active and not pending;
    update autec.spaces set company_id = c;
    update autec.space_members set company_id = c;
    update autec.audit_log set company_id = c;
  end if;
end $$;

alter table autec.profiles alter column company_id set not null, add unique (id, company_id), drop column pending;
alter table autec.spaces alter column company_id set not null, add unique (id, company_id),
  add foreign key (owner_id, company_id) references autec.profiles (id, company_id);
alter table autec.space_members alter column company_id set not null,
  add foreign key (space_id, company_id) references autec.spaces (id, company_id) on delete cascade,
  add foreign key (user_id, company_id) references autec.profiles (id, company_id);
create index profiles_company on autec.profiles (company_id);
create index audit_log_company on autec.audit_log (company_id, id desc);
alter table autec.settings drop column notice_token_hash, drop column require_approval, drop column allowed_domains;

-- ── auxiliares ──────────────────────────────────────────────

create or replace function autec.log(who bigint, what text, info jsonb default null) returns void
language sql set search_path = '' as $$
  insert into autec.audit_log (user_id, company_id, action, detail) select p.id, p.company_id, what, info from autec.profiles p where p.id = who;
$$;

create function autec.secret_hash(k text) returns text
language sql immutable set search_path = '' as $$ select encode(sha256(convert_to(k, 'utf8')), 'hex'); $$;

create function autec.new_secret() returns text
language sql volatile set search_path = '' as $$ select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''); $$;

create or replace function autec.user_json(p autec.profiles) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id, 'name', p.name, 'email', p.email, 'role', p.role, 'active', p.active,
    'initials', coalesce(nullif(upper(left(split_part(p.name, ' ', 1), 1) || left(split_part(p.name, ' ', 2), 1)), ''), '?'),
    -- no horário de Brasília: a tela mostra só o dia
    'createdAt', p.created_at at time zone 'America/Sao_Paulo', 'lastLoginAt', p.last_login_at at time zone 'America/Sao_Paulo',
    'termsVersion', p.terms_version, 'termsCurrent', (select terms_version from autec.settings));
$$;

create or replace function autec.me() returns autec.profiles
language plpgsql stable set search_path = '' as $$
declare p autec.profiles;
begin
  if not autec.session_ok() then perform autec.fail(401, 'Sessão expirada. Entre novamente.'); end if;
  select * into p from autec.profiles where uid = auth.uid();
  if p.id is null or not p.active then perform autec.fail(401, 'Sessão encerrada. Entre novamente.'); end if;
  if not (select active from autec.companies where id = p.company_id) then perform autec.fail(401, 'O acesso da sua empresa está suspenso.'); end if;
  return p;
end $$;

/* Entrada. No primeiro acesso cria o perfil: com convite, na empresa de quem convidou; sem convite, numa empresa nova. */
create or replace function autec.enter(args jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare p autec.profiles; u record; i autec.invites; cid bigint; r text; old bigint; terms text; k text := nullif(args ->> 'invite', '');
begin
  if not autec.session_ok() then perform autec.fail(401, 'Sessão expirada. Entre novamente.'); end if;
  -- uma entrada por vez para a mesma conta
  perform pg_advisory_xact_lock(hashtextextended('autec.enter:' || auth.uid()::text, 0));
  select * into p from autec.profiles where uid = auth.uid();
  select lower(email) as email, raw_user_meta_data as meta into u from auth.users where id = auth.uid();
  if k is not null then
    select x.* into i from autec.invites x join autec.companies c on c.id = x.company_id and c.active
      where x.token_hash = autec.secret_hash(k) and x.email = u.email and x.expires_at > now() for update of x;
    if i.id is null and p.id is null then
      perform autec.fail(410, 'Este convite venceu, já foi usado ou é para outro e-mail. Peça um novo ao administrador.'); end if;
  end if;

  if p.id is null then
    if coalesce(u.email, '') = '' then perform autec.fail(400, 'A conta não informou um e-mail'); end if;
    if i.id is not null then cid := i.company_id; r := i.role;
    else
      if not (select allow_signup from autec.settings) then
        perform autec.fail(403, 'A criação de novas empresas está fechada. Para entrar numa equipe, abra o link do convite.'); end if;
      insert into autec.companies (name) values (left(coalesce(nullif(trim(args ->> 'company'), ''), 'Empresa de ' || split_part(u.email, '@', 1)), 120)) returning id into cid;
      r := 'admin';
    end if;
    if (args ->> 'terms')::boolean then select terms_version into terms from autec.settings; end if;
    insert into autec.profiles (uid, company_id, name, email, role, terms_version, terms_accepted_at)
    values (auth.uid(), cid, left(coalesce(nullif(trim(u.meta ->> 'name'), ''), split_part(u.email, '@', 1)), 120), u.email, r, terms, case when terms is not null then now() end)
    returning * into p;
    delete from autec.invites where id = i.id;
    perform autec.log(p.id, 'auth.register', jsonb_build_object('role', p.role, 'invited', i.id is not null));
  elsif i.id is not null and i.company_id = p.company_id then
    delete from autec.invites where id = i.id;
  elsif i.id is not null then
    -- criou a conta sem abrir o convite: só muda de empresa se estava sozinha e sem nada guardado
    old := p.company_id;
    perform 1 from autec.companies where id = old for update;
    if exists (select 1 from autec.profiles where company_id = old and id <> p.id)
       or exists (select 1 from autec.spaces s where s.company_id = old and (s.kind = 'shared' or s.data -> 'folders' <> '[]'
         or exists (select 1 from autec.doc_ids(s.data)) or exists (select 1 from autec.space_documents d where d.space_id = s.id)
         or coalesce(s.data -> 'sheets', '{}') <> '{}' or coalesce(s.data -> 'vendors', '{}') <> '{}')) then
      perform autec.fail(409, 'Este e-mail já é usado em outra empresa no Autec. Peça o convite para outro e-mail.'); end if;
    delete from autec.spaces where company_id = old;
    delete from autec.audit_log where company_id = old;
    update autec.profiles set company_id = i.company_id, role = i.role, active = true, notice_email = false where id = p.id returning * into p;
    delete from autec.companies where id = old;
    delete from autec.invites where id = i.id;
    perform autec.log(p.id, 'auth.register', jsonb_build_object('role', p.role, 'invited', true));
  end if;

  if not p.active then perform autec.fail(403, 'Seu acesso está desativado. Fale com o administrador.'); end if;
  if not (select active from autec.companies where id = p.company_id) then
    perform autec.fail(403, 'O acesso da sua empresa está suspenso. Fale com o suporte do Autec.'); end if;
  if (args ->> 'login')::boolean then
    update autec.profiles set last_login_at = now() where id = p.id returning * into p;
    perform autec.log(p.id, 'auth.login');
  end if;
  return jsonb_build_object('user', autec.user_json(p) || jsonb_build_object('company', (select name from autec.companies where id = p.company_id)));
end $$;

drop function autec.usage();
/* Espaço usado pela empresa. O total do projeto inteiro também conta, para nunca passar do plano grátis. */
create function autec.usage(cid bigint) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('files', mine.n, 'filesMax', least(coalesce(c.max_files_bytes, g.max_files_bytes), g.max_files_bytes),
    'full', mine.n >= coalesce(c.max_files_bytes, g.max_files_bytes) or total.n >= g.max_files_bytes
      or pg_catalog.pg_database_size(pg_catalog.current_database()) >= g.max_db_bytes)
  from autec.settings g join autec.companies c on c.id = cid,
    lateral (select coalesce(sum((o.metadata ->> 'size')::bigint), 0)::bigint as n from storage.objects o where o.bucket_id = 'autec-docs') total,
    lateral (select coalesce(sum((o.metadata ->> 'size')::bigint), 0)::bigint as n from storage.objects o
      join autec.space_documents d on d.document_id = o.name join autec.spaces s on s.id = d.space_id
      where o.bucket_id = 'autec-docs' and s.company_id = cid) mine;
$$;

-- ── operações ───────────────────────────────────────────────

create or replace function autec.list_spaces(p autec.profiles) returns jsonb
language plpgsql set search_path = '' as $$
declare sid bigint;
begin
  if not exists (select 1 from autec.spaces where owner_id = p.id and kind = 'personal') then
    insert into autec.spaces (kind, owner_id, company_id) values ('personal', p.id, p.company_id) on conflict do nothing returning id into sid;
    if sid is not null then insert into autec.space_members (space_id, user_id, company_id, role) values (sid, p.id, p.company_id, 'owner'); end if;
  end if;
  return jsonb_build_object(
    'spaces', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'kind', s.kind, 'name', s.name, 'role', m.role, 'rev', s.rev, 'data', s.data,
        'owner', jsonb_build_object('id', o.id, 'name', o.name)) order by s.kind, s.id), '[]')
      from autec.space_members m join autec.spaces s on s.id = m.space_id join autec.profiles o on o.id = s.owner_id where m.user_id = p.id),
    'trash', (select coalesce(jsonb_agg(d.document_id), '[]') from autec.space_documents d
      join autec.space_members m on m.space_id = d.space_id and m.user_id = p.id and m.role <> 'viewer' where d.removed_at is not null));
end $$;

create or replace function autec.share_folder(p autec.profiles, args jsonb) returns jsonb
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
  insert into autec.spaces (kind, owner_id, company_id, name, data, rev) values ('shared', p.id, p.company_id, trim(args ->> 'name'), part, 1) returning id into sid;
  insert into autec.space_members (space_id, user_id, company_id, role) values (sid, p.id, p.company_id, 'owner');
  update autec.space_documents set space_id = sid where space_id = s.id and document_id in (select autec.doc_ids(part));
  update autec.spaces set data = rest, rev = rev + 1, updated_at = now() where id = s.id;
  perform autec.log(p.id, 'space.share', jsonb_build_object('spaceId', sid));
  return jsonb_build_object('spaceId', sid, 'sourceRev', s.rev + 1);
end $$;

create or replace function autec.member_op(p autec.profiles, op text, args jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare s autec.spaces; t autec.profiles; sid bigint := (args ->> 'id')::bigint; r text := args ->> 'role'; cur text; self boolean;
begin
  self := op = 'member.remove' and (args ->> 'userId')::bigint = p.id;
  s := autec.need(p.id, sid, case when op = 'members' or self then 'read' else 'owner' end);
  if op = 'members' then return jsonb_build_object('members', autec.members_json(sid)); end if;
  if op in ('member.add', 'member.role') and coalesce(r, '') not in ('editor', 'viewer') then perform autec.fail(400, 'Papel inválido'); end if;
  if op = 'member.add' then
    if s.kind <> 'shared' then perform autec.fail(400, 'Compartilhe uma pasta para adicionar pessoas'); end if;
    select * into t from autec.profiles where email = lower(trim(args ->> 'email')) and company_id = p.company_id and active;
    if t.id is null then perform autec.fail(404, 'Não encontramos uma conta ativa com este e-mail na sua empresa. O administrador pode convidar a pessoa.'); end if;
    if t.id = p.id then perform autec.fail(400, 'Você já é o dono desta pasta'); end if;
    insert into autec.space_members (space_id, user_id, company_id, role) values (sid, t.id, p.company_id, r) on conflict (space_id, user_id) do update set role = excluded.role;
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

create or replace function autec.admin_op(p autec.profiles, op text, args jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare t autec.profiles; x autec.profiles; pw text := args ->> 'password'; s record; n int := 0;
begin
  if p.role <> 'admin' then perform autec.fail(403, 'Só administradores podem fazer isso'); end if;
  if op = 'users' then
    return jsonb_build_object('users', (select coalesce(jsonb_agg(autec.user_json(u) order by u.name), '[]') from autec.profiles u where u.company_id = p.company_id));
  elsif op = 'audit' then
    return jsonb_build_object('entries', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'action', a.action, 'detail', a.detail,
        'at', to_char(a.at at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'), 'user', a.name) order by a.id desc), '[]')
      from (select l.*, u.name from autec.audit_log l left join autec.profiles u on u.id = l.user_id where l.company_id = p.company_id
        order by l.id desc limit least(greatest(coalesce((args ->> 'limit')::int, 100), 1), 500)) a));
  end if;
  select * into t from autec.profiles where id = (args ->> 'id')::bigint and company_id = p.company_id for update;
  if t.id is null then perform autec.fail(404, 'Usuário não encontrado'); end if;
  if op = 'user.update' then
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
    select * into x from autec.profiles where id = (args ->> 'to')::bigint and company_id = p.company_id;
    if t.active then perform autec.fail(400, 'Desative a conta antes de transferir os arquivos dela'); end if;
    if x.id is null or not x.active or x.id = t.id then perform autec.fail(400, 'Escolha uma conta ativa para receber os arquivos'); end if;
    for s in select id, kind from autec.spaces where owner_id = t.id for update loop
      update autec.spaces set owner_id = x.id, kind = 'shared', name = case when s.kind = 'personal' then left('Arquivos de ' || t.name, 200) else name end where id = s.id;
      delete from autec.space_members where space_id = s.id and user_id = t.id;
      insert into autec.space_members (space_id, user_id, company_id, role) values (s.id, x.id, p.company_id, 'owner') on conflict (space_id, user_id) do update set role = 'owner';
      n := n + 1;
    end loop;
  else perform autec.fail(404, 'Operação desconhecida'); end if;
  -- a senha nunca vai para o registro
  perform autec.log(p.id, op, jsonb_strip_nulls((args - 'password') || jsonb_build_object('id', t.id)));
  return jsonb_build_object('spaces', n);
end $$;

/* Dados da empresa e convites (só administradores). */
create function autec.company_op(p autec.profiles, op text, args jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare k text; e text := lower(trim(coalesce(args ->> 'email', ''))); n text := trim(coalesce(args ->> 'name', ''));
begin
  if p.role <> 'admin' then perform autec.fail(403, 'Só administradores podem fazer isso'); end if;
  if op = 'company.rename' then
    if length(n) not between 1 and 120 then perform autec.fail(400, 'Informe o nome da empresa'); end if;
    update autec.companies set name = n where id = p.company_id;
    perform autec.log(p.id, op);
  elsif op = 'invite.create' then
    if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(e) > 254 then perform autec.fail(400, 'E-mail inválido'); end if;
    if coalesce(args ->> 'role', '') not in ('admin', 'user') then perform autec.fail(400, 'Perfil inválido'); end if;
    if exists (select 1 from autec.profiles where email = e and company_id = p.company_id) then perform autec.fail(409, 'Esta pessoa já faz parte da empresa'); end if;
    if (select count(*) from autec.invites where company_id = p.company_id) >= 200 then perform autec.fail(429, 'Há convites demais em aberto. Cancele os antigos.'); end if;
    k := autec.new_secret();
    -- convidar de novo troca o link: o anterior para de valer
    insert into autec.invites (company_id, email, role, token_hash, created_by) values (p.company_id, e, args ->> 'role', autec.secret_hash(k), p.id)
      on conflict (company_id, email) do update set role = excluded.role, token_hash = excluded.token_hash, created_by = excluded.created_by,
        created_at = now(), expires_at = now() + interval '7 days';
    perform autec.log(p.id, op, jsonb_build_object('email', e, 'role', args ->> 'role'));
  elsif op = 'invite.delete' then
    delete from autec.invites where id = (args ->> 'id')::bigint and company_id = p.company_id;
    perform autec.log(p.id, op);
  end if;
  return jsonb_strip_nulls(jsonb_build_object('token', k, 'name', (select name from autec.companies where id = p.company_id),
    'invites', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'email', x.email, 'role', x.role, 'expired', x.expires_at <= now(),
        'expiresAt', x.expires_at at time zone 'America/Sao_Paulo') order by x.email), '[]')
      from autec.invites x where x.company_id = p.company_id)));
end $$;

create or replace function autec.notice_prefs(p autec.profiles) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('email', p.notice_email, 'days', p.notice_days, 'frequency', p.notice_frequency, 'to', p.email,
    'webhook', null, 'calendarUrl', null, 'mailConfigured', (select notice_token_hash is not null from autec.companies where id = p.company_id));
$$;

create or replace function autec.notice_op(p autec.profiles, op text, args jsonb) returns jsonb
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
    k := autec.new_secret();
    update autec.companies set notice_token_hash = autec.secret_hash(k) where id = p.company_id;
    perform autec.log(p.id, op);
    return jsonb_build_object('token', k);
  elsif op = 'notices.off' then
    if p.role <> 'admin' then perform autec.fail(403, 'Só administradores podem fazer isso'); end if;
    update autec.companies set notice_token_hash = null where id = p.company_id;
    perform autec.log(p.id, op);
  end if;
  return autec.notice_prefs(p);
end $$;

create or replace function autec.notices_due(args jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare k text := coalesce(nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-autec-token', '');
  cid bigint; today date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  select id into cid from autec.companies where notice_token_hash = autec.secret_hash(k) and active;
  if cid is null then perform autec.fail(401, 'Chave da automação inválida'); end if;
  return jsonb_build_object('today', today, 'people', (
    with who as (
      select * from autec.profiles where company_id = cid and active and notice_email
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

create or replace function autec.dispatch(op text, args jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p autec.profiles; s autec.spaces; q text; owner_space bigint;
begin
  if op = 'config' then
    return (select jsonb_build_object('ok', true, 'signup', allow_signup) from autec.settings);
  end if;
  if op = 'enter' then return autec.enter(args); end if;
  if op = 'invite.info' then -- a tela de cadastro mostra a empresa e o e-mail; quem não tem o link não descobre nada
    return coalesce((select jsonb_build_object('company', c.name, 'email', i.email) from autec.invites i join autec.companies c on c.id = i.company_id and c.active
      where i.token_hash = autec.secret_hash(coalesce(args ->> 'token', '')) and i.expires_at > now()), '{}');
  end if;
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
        from (select * from autec.profiles u where u.company_id = p.company_id and u.active and u.id <> p.id
          and (strpos(u.email, q) > 0 or strpos(lower(u.name), q) > 0) order by u.name limit 8) u));
    when 'file.claim' then -- antes de enviar: reserva o documento para o espaço
      s := autec.need(p.id, (args ->> 'id')::bigint, 'edit');
      if coalesce(args ->> 'doc', '') !~ '^[A-Za-z0-9_.-]{1,120}$' then perform autec.fail(400, 'Identificador de documento inválido'); end if;
      if (autec.usage(p.company_id) ->> 'full')::boolean then perform autec.fail(507, 'O espaço para arquivos acabou. Fale com o administrador.'); end if;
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
      return autec.usage(p.company_id) - 'full';
    when 'export' then
      perform autec.log(p.id, 'data.export');
      return jsonb_build_object('generatedAt', now(), 'account', autec.user_json(p),
        'spaces', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', x.id, 'kind', x.kind, 'name', x.name, 'role', m.role,
            'content', case when m.role = 'owner' then x.data end))), '[]')
          from autec.space_members m join autec.spaces x on x.id = m.space_id where m.user_id = p.id),
        'activity', (select coalesce(jsonb_agg(jsonb_build_object('action', a.action, 'detail', a.detail, 'at', a.at)), '[]')
          from (select * from autec.audit_log where user_id = p.id order by id desc limit 500) a));
    when 'company.get', 'company.rename', 'invite.create', 'invite.delete' then return autec.company_op(p, op, args);
    when 'users', 'audit', 'user.update', 'user.password', 'user.transfer' then return autec.admin_op(p, op, args);
    else perform autec.fail(404, 'Operação desconhecida');
  end case;
  return '{"ok":true}';
end $$;

create or replace function autec.file_ok(doc text, level text) returns boolean
language sql stable security definer set search_path = '' as $$
  select autec.session_ok() and exists (
    select 1 from autec.space_documents d
    join autec.space_members m on m.space_id = d.space_id
    join autec.profiles p on p.id = m.user_id
    join autec.companies c on c.id = p.company_id and c.active
    where d.document_id = doc and p.uid = auth.uid() and p.active
      and (m.role <> 'viewer' or (level = 'read' and d.removed_at is null))
      and (level <> 'delete' or d.removed_at is not null));
$$;

-- funções novas nascem abertas a todos: fecha de novo (as liberadas ao site continuam as mesmas)
revoke all on all functions in schema autec from public;
