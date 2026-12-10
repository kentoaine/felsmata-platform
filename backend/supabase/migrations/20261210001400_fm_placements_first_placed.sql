begin;

alter table public.fm_placements add column first_placed_at timestamptz;

-- 既存行で分かるのは、最後の計画に記録された開始時刻まで。
-- そのため、再計画で置き直された過去の行は、最初に置いた時刻ではなく、あとの時刻で埋まる。
-- 過去の行は正しく復元できないが、この migration から 28 日で履歴の窓から抜けるので、このままにする。
update public.fm_placements set first_placed_at = placed_at;
alter table public.fm_placements alter column first_placed_at set not null;

create function public.fm_set_first_placed_at() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.first_placed_at := new.placed_at;
  else
    new.first_placed_at := old.first_placed_at;
  end if;
  return new;
end
$$;
create trigger fm_set_first_placed_at before insert or update on public.fm_placements
  for each row execute function public.fm_set_first_placed_at();
revoke all on function public.fm_set_first_placed_at() from public, anon, authenticated;

commit;
