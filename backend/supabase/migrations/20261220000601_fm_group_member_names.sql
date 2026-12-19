begin;

-- チームごとの表示名（未決 Q1 の実装案）。本人が入力した名前だけを入れ、メールアドレスや外部の氏名から自動では入れない。
-- 見える範囲は所属の行と同じ（owner は承認待ちを含む全員、member は参加中の人）。
alter table public.fm_group_memberships
  add column display_name text
  check (display_name is null or (
    char_length(display_name) between 1 and 20 and display_name = btrim(display_name) and display_name !~ '[[:cntrl:]]'
  ));

-- 抜けた・外されたら名前を消し、もう一度参加したときに前の名前が戻らないようにする。
create function fm_private.clear_member_display_name() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.display_name := null;
  return new;
end $$;
create trigger fm_group_clear_display_name before update of status on public.fm_group_memberships
  for each row when (new.status in ('left', 'removed')) execute function fm_private.clear_member_display_name();
revoke all on function fm_private.clear_member_display_name() from public, anon, authenticated;

-- 本人だけが自分の名前を変える。参加中か承認待ちで、止まっていないグループに限る。空や null で消す。
create function public.fm_group_set_display_name(p_group_id uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := fm_private.group_user_id();
begin
  if actor is null then raise insufficient_privilege; end if;
  update public.fm_group_memberships m set display_name = nullif(btrim(p_name), '')
    from public.fm_group_groups g
    where m.group_id = p_group_id and m.user_id = actor and m.status in ('active', 'pending')
      and g.id = m.group_id and g.status = 'active';
  if not found then raise insufficient_privilege; end if;
end $$;
revoke all on function public.fm_group_set_display_name(uuid, text) from public, anon;
grant execute on function public.fm_group_set_display_name(uuid, text) to authenticated;

commit;
