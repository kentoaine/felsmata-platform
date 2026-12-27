-- 古い初回確認（v1、v2）の後始末。置き換え先の対話（fm_private.dialogues、dialogue_items、dialogue_questions）は
-- 20261226153035 で作成済みで、この移行は対話の表の定義もデータも変えない。
-- 消す 4 表のうち introduction_topics と introduction_questions は固定の一覧。agent_introductions と introduction_items は
-- 古い初回確認のセッション（send_until と review_until の期限つき）と、その候補と答えの状態。
-- 古い形式を呼ぶ API と画面は同じ変更で無くなり、移す先も無いので、退避せずに消す。
-- 公開関数 3 つは、引数、戻り値の型、security definer、search_path = '' を変えず、対話だけを読む本体に置き換える。
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create or replace function public.fm_read_introduction(p_id uuid) returns jsonb
language sql security definer set search_path = '' as $$
  select coalesce(fm_private.dialogue_result((fm_private.owned_dialogue(p_id)).id),'{"error":"inactive"}'::jsonb)
$$;

create or replace function public.fm_close_introduction(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if (fm_private.owned_dialogue(p_id)).id is null then return '{"error":"inactive"}'; end if;
  delete from fm_private.dialogues where id = p_id;
  return '{"closed":true}';
end $$;

create or replace function public.fm_mcp_get_introduction(p_token_hash text) returns jsonb
language sql security definer set search_path = '' as $$
  select coalesce(fm_private.next_dialogue_question(p_token_hash),'{"error":"inactive"}'::jsonb)
$$;

drop function public.fm_mcp_share_introduction(text,uuid,jsonb),
  public.fm_mcp_share_introduction_v2(text,uuid,jsonb),
  public.fm_begin_introduction(uuid), public.fm_begin_introduction(uuid,integer),
  public.fm_read_introduction(uuid,integer), public.fm_decide_introduction(uuid,text,boolean),
  public.fm_decide_introduction(uuid,text,boolean,jsonb), public.fm_decide_introduction(uuid,text,boolean,jsonb,integer);

drop trigger fm_discard_grant_introduction on public.fm_mcp_grants;
drop trigger fm_discard_consent_introductions on public.fm_profiles;
drop trigger fm_discard_profile_introductions on public.fm_profiles;

drop function fm_private.fm_read_introduction(uuid), fm_private.fm_close_introduction(uuid),
  fm_private.fm_mcp_get_introduction(text), fm_private.discard_introductions(),
  fm_private.deliver_introduction(text,uuid,jsonb,boolean), fm_private.owned_introduction(uuid),
  fm_private.introduction_access(uuid,text), fm_private.introduction_result(uuid),
  fm_private.introduction_result(uuid,integer);

drop table fm_private.introduction_items;
drop table fm_private.agent_introductions, fm_private.introduction_questions, fm_private.introduction_topics;
commit;
