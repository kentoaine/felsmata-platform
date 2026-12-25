begin;
set local lock_timeout = '2s';

create function public.fm_mcp_intake_memories(p_token_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
begin
  if fm_private.mcp_writes_context(g) is not true or not exists (
    select from public.fm_profiles p where p.user_id = g.user_id and p.ai_consent_version = 'ai-v2' and p.ai_consent_at is not null
  ) then return null; end if;
  return jsonb_build_object(
    'memories', coalesce((select jsonb_agg(m) from (
      select id, kind, body, context_kind, context, confirmed_at, created_at, expires_at
      from public.fm_memories where user_id = g.user_id and kind = 'long' and confirmed_at is not null
        and superseded_at is null and superseded_by is null order by confirmed_at desc, id limit 500
    ) m), '[]'::jsonb),
    'schedules', coalesce((select jsonb_agg(c) from (
      select id, kind, statement, structured from public.fm_context_items
      where user_id = g.user_id and kind in ('routine','commitment') and status = 'accepted'
        and superseded_at is null and structured is not null and (expires_at is null or expires_at > now())
      order by created_at desc, id limit 200
    ) c), '[]'::jsonb)
  );
end $$;

revoke all on function public.fm_mcp_intake_memories(text) from public, anon, authenticated;
grant execute on function public.fm_mcp_intake_memories(text) to service_role;
commit;
