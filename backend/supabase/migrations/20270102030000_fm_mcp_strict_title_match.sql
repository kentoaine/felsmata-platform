begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create function fm_private.mcp_title_canon(a text) returns text
language sql immutable strict set search_path = '' as $$
  select regexp_replace(a, 'の?(発表|プレゼン(テーション)?)(用)?の?資料|の?スライド', 'スライド', 'g')
$$;
revoke all on function fm_private.mcp_title_canon(text) from public, anon, authenticated;

-- 共通の書式で宛先や対象だけが違う用件は、埋め込みが近くても別に残す。
create or replace function fm_private.mcp_similarity(a text, b text, x extensions.vector, y extensions.vector) returns float8
language sql immutable set search_path = '' as $$
  select case when a = b then 1
    when btrim(regexp_replace(a, '[^0-9]+', ' ', 'g')) <> btrim(regexp_replace(b, '[^0-9]+', ' ', 'g')) then 0
    when fm_private.mcp_title_canon(a) = fm_private.mcp_title_canon(b) then 1
    when fm_private.mcp_overlap(a, b) >= 0.80 then 0
    when x is not null and y is not null then 1 - (x operator(extensions.<=>) y)
    else fm_private.mcp_overlap(a, b) end
$$;

commit;
