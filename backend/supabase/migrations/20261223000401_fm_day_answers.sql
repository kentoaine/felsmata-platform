begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table public.fm_task_nodes add column prep_requested boolean not null default false,
  add constraint fm_task_nodes_prep_action check (not prep_requested or (is_action and ai_assist is not distinct from 'prep'));

create table public.fm_day_answers (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  question_id text not null check (question_id ~ '^(task|context|shortage|evening)-[0-9a-f-]{1,80}$'),
  option_hash text not null check (option_hash ~ '^[0-9a-f]{64}$'),
  primary key (user_id, question_id)
);
alter table public.fm_day_answers enable row level security;
revoke all on public.fm_day_answers from public, anon, authenticated;
grant select on public.fm_day_answers to authenticated;
create policy fm_day_answers_own on public.fm_day_answers for select to authenticated
  using (user_id = (select auth.uid()));

create function public.fm_answer_day_question(p_id text, p_hash text, p_effect jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  change jsonb := p_effect->'task';
  target uuid := change->>'id';
  closing jsonb := p_effect->'question';
  context_reply jsonb := p_effect->'context';
  affected integer;
begin
  if owner_id is null then raise insufficient_privilege; end if;
  insert into public.fm_day_answers (user_id, question_id, option_hash) values (owner_id, p_id, p_hash)
    on conflict do nothing;
  if not found then
    return (select case when option_hash = p_hash then 'replayed' else 'conflict' end
      from public.fm_day_answers where user_id = owner_id and question_id = p_id);
  end if;

  if context_reply is not null then
    perform 1 from public.fm_context_items
      where id = (context_reply->>'id')::uuid and user_id = owner_id and status = 'pending'
        and (expires_at is null or expires_at > now()) for update;
    if not found then raise sqlstate 'PT409' using message = 'question changed'; end if;
    perform public.fm_reply_context((context_reply->>'id')::uuid, (context_reply->>'accept')::boolean);
  end if;

  if change is not null then
    perform 1 from public.fm_tasks where id = target and user_id = owner_id and status = 'open'
      and completed_at is null and updated_at = (change->>'updated_at')::timestamptz for update;
    if not found then raise sqlstate 'PT409' using message = 'task changed'; end if;
  end if;
  if closing is not null then
    update public.fm_task_questions set closed_at = now(), answer = coalesce(options->>((closing->>'option')::int), closing->>'answer')
      where id = (closing->>'id')::uuid and user_id = owner_id and task_id = target and closed_at is null
        and (not (closing ? 'option') or (closing->>'option')::int between 0 and jsonb_array_length(options) - 1);
    if not found then raise sqlstate 'PT409' using message = 'question changed'; end if;
  end if;
  if change ? 'due_at' then
    update public.fm_tasks set due_at = (change->>'due_at')::timestamptz where id = target and user_id = owner_id;
  end if;
  if change ? 'planned_at' then
    update public.fm_tasks set planned_at = null where id = target and user_id = owner_id;
  end if;
  if change ? 'quantity' then
    update public.fm_tasks set quantity = (change->>'quantity')::int where id = target and user_id = owner_id;
  end if;
  if change ? 'nodes' then
    update public.fm_task_nodes n set minutes = coalesce(x.minutes, n.minutes),
      minutes_source = case when x.minutes is not null then 'table' else n.minutes_source end,
      position = coalesce(x.position, n.position), prep_requested = coalesce(x.prep_requested, n.prep_requested)
    from jsonb_to_recordset(change->'nodes') x(id uuid, minutes int, position int, prep_requested boolean)
    where n.id = x.id and n.task_id = target and n.user_id = owner_id and n.archived_at is null and n.done_at is null
      and (x.minutes is null or coalesce(n.minutes_source, '') not in ('stated', 'observed'))
      and (x.prep_requested is not true or (
        exists (select from public.fm_mcp_grants g where g.user_id = owner_id and g.revoked_at is null
          and fm_private.mcp_writes_context(g))
        and exists (select from public.fm_profiles p where p.user_id = owner_id
          and p.ai_consent_version = 'ai-v2' and p.ai_consent_at is not null)
        and not exists (select from public.fm_task_preparations r where r.task_id = target and r.node_id = n.id)
      ));
    get diagnostics affected = row_count;
    if affected <> jsonb_array_length(change->'nodes') then raise sqlstate 'PT409' using message = 'action changed'; end if;
  end if;
  return 'applied';
end
$$;
revoke all on function public.fm_answer_day_question(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.fm_answer_day_question(text,text,jsonb) to authenticated;
commit;
