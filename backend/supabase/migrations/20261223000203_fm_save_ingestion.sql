begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- 貼り付け・共有した文章から取り出した内容を、処理済みの記録と一緒に確定する。同じ用件・同じ候補は増やさない。
create function public.fm_save_ingestion(p_capture_id uuid, p_source text, p_tasks jsonb, p_items jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  item jsonb;
begin
  if u is null or p_source not in ('paste', 'share') then raise invalid_parameter_value; end if;
  insert into public.fm_captures(user_id, capture_id) values (u, p_capture_id) on conflict do nothing;
  if not found then return false; end if;

  -- MCP からの提案と同時に届いても二重にしないよう、同じ順番待ちに入る。
  perform fm_private.mcp_remaining(u, 'inbox');
  for item in select value from jsonb_array_elements(p_tasks) loop
    begin
      if not fm_private.mcp_text_ok(item->>'title', 120) then raise invalid_parameter_value; end if;
      continue when fm_private.mcp_title_match(u, item->>'title', null) is not null;
      insert into public.fm_tasks(id, user_id, title, due_at, status, source)
        values ((item->>'id')::uuid, u, item->>'title', (item->>'due_at')::timestamptz, 'inbox', 'import');
      insert into public.fm_task_origins(task_id, kind, label, excerpt)
        values ((item->>'id')::uuid, 'other', case p_source when 'paste' then '貼り付けた文章' else '共有した文章' end,
          case when fm_private.mcp_material_ok(item->>'evidence', 300) then item->>'evidence' end);
    exception when data_exception or check_violation then null;
    end;
  end loop;

  perform fm_private.mcp_remaining(u, 'context');
  for item in select value from jsonb_array_elements(p_items) loop
    begin
      continue when fm_private.context_match(u, item) is not null;
      perform fm_private.add_context_item(u, p_source, null, item);
    exception when data_exception or check_violation then null;
    end;
  end loop;
  return true;
end
$$;

revoke all on function public.fm_save_ingestion(uuid, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.fm_save_ingestion(uuid, text, jsonb, jsonb) to authenticated;
commit;
