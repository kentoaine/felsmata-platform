begin;

create function fm_private.mcp_text_ok(p_text text, p_max int) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(char_length(p_text) between 1 and p_max and btrim(normalize(p_text, NFKC)) <> ''
    and p_text !~ U&'[[:cntrl:]\0080-\009f\00ad\061c\200b-\200f\202a-\202e\2060-\206f\feff]'
    and lower(regexp_replace(normalize(p_text, NFKC), '[[:space:]]', '', 'g'))
      !~ '健康|体調|病|薬|通院|受診|健診|検診|診察|診断|治療|症状|睡眠|体重|体温|心拍|血圧|血糖|血中酸素|脈拍|疲労|疲れ|発熱|頭痛|不調|寝不足|余裕の目安|調子が|気分が悪|動悸|息切れ|酸素飽和度|体力が|しんど|だるい|めまい|コンディション|hrv|bpm|spo2|mmhg|heartrate|bloodpressure|bloodsugar|headache|fatigue|unwell|fever|medication|illness|sleepdebt|exhausted|condition_?(score|level|note)|緯度|経度|latitude|longitude', false)
$$;

create function fm_private.mcp_material_ok(p_text text, p_max int) returns boolean
language sql immutable set search_path = '' as $$
  select fm_private.mcp_text_ok(p_text, p_max)
    and regexp_replace(normalize(p_text, NFKC), '[[:space:]().・/ー-]', '', 'g') !~ '@|〒|丁目|番地|号室|[0-9]{10,}'
$$;

create function fm_private.mcp_url_ok(p_url text) returns boolean
language sql immutable set search_path = '' as $$
  select fm_private.mcp_text_ok(p_url, 2048)
    and p_url ~ '^https://([a-zA-Z0-9_-]+(\.[a-zA-Z0-9_-]+)*\.?|\[[a-fA-F0-9:.]+\])(:[0-9]{1,5})?([/?#][^[:space:]\\]*)?$'
    and p_url !~* '%(0[0-9a-f]|1[0-9a-f]|7f)'
$$;

create table public.fm_task_origins (
  task_id uuid primary key references public.fm_tasks(id) on delete cascade,
  kind text not null check (kind in ('mail','chat','calendar','document','other')),
  label text not null check (fm_private.mcp_material_ok(label, 80)),
  excerpt text check (excerpt is null or fm_private.mcp_material_ok(excerpt, 300)),
  url text check (url is null or fm_private.mcp_url_ok(url))
);
alter table public.fm_task_origins enable row level security;
revoke all on public.fm_task_origins from public, anon, authenticated;
grant select on public.fm_task_origins to authenticated;
create policy fm_task_origins_own on public.fm_task_origins for select to authenticated
  using (exists (select from public.fm_tasks t where t.id = task_id and t.user_id = (select auth.uid())));

-- 既存タスクへの提案にも参照を結び、改題・完了・接続の更新後も同じ用件を戻さない。
create table fm_private.mcp_task_refs (
  user_id uuid not null references auth.users(id) on delete cascade,
  client_id text not null,
  reference_hash text not null check (reference_hash ~ '^[0-9a-f]{64}$'),
  task_id uuid not null references public.fm_tasks(id) on delete cascade,
  primary key (user_id, client_id, reference_hash)
);
create index mcp_task_refs_task on fm_private.mcp_task_refs(task_id);

-- 本人が削除しても24時間の枠を戻さない。内容もタスク ID も記録しない。
create table fm_private.mcp_writes (
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  written_at timestamptz not null default clock_timestamp()
);
create index mcp_writes_window on fm_private.mcp_writes(user_id, action, written_at);
alter table fm_private.mcp_task_refs enable row level security;
alter table fm_private.mcp_writes enable row level security;
revoke all on fm_private.mcp_task_refs, fm_private.mcp_writes from public, anon, authenticated;
insert into fm_private.mcp_writes (user_id, action, written_at)
  select user_id, 'inbox', created_at from public.fm_tasks
  where source = 'mcp' and created_at > now() - interval '24 hours';

create function fm_private.mcp_remaining(p_user uuid, p_action text) returns int
language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('fm_mcp_' || p_action), hashtext(p_user::text));
  delete from fm_private.mcp_writes where user_id = p_user and action = p_action
    and written_at <= clock_timestamp() - interval '24 hours';
  return (select greatest(0, 20 - count(*)::int) from fm_private.mcp_writes
    where user_id = p_user and action = p_action);
end
$$;

create function fm_private.mcp_inbox_task(p_user uuid, p_title text, p_due_at timestamptz) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  task uuid;
begin
  insert into fm_private.mcp_writes(user_id, action) values (p_user, 'inbox');
  insert into public.fm_tasks(user_id, title, due_at, status, source)
    values (p_user, p_title, p_due_at, 'inbox', 'mcp') returning id into task;
  return task;
end
$$;

create or replace function public.fm_mcp_add_task(p_token_hash text, p_title text, p_due_at timestamptz default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := (fm_private.mcp_grant(p_token_hash)).user_id;
begin
  if fm_private.mcp_remaining(u, 'inbox') = 0 then
    raise exception 'too many mcp tasks' using errcode = '54000';
  end if;
  return fm_private.mcp_inbox_task(u, p_title, p_due_at);
end
$$;

revoke all on function fm_private.mcp_text_ok(text,int), fm_private.mcp_material_ok(text,int),
  fm_private.mcp_url_ok(text), fm_private.mcp_remaining(uuid,text), fm_private.mcp_inbox_task(uuid,text,timestamptz)
  from public, anon, authenticated;
commit;
