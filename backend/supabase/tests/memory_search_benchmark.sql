\set ON_ERROR_STOP on
begin;
insert into auth.users values (md5('memory-benchmark')::uuid);
select set_config('request.jwt.claim.sub', md5('memory-benchmark')::uuid::text, true);
insert into public.fm_profiles(user_id,ai_consent_version,ai_consent_at) values (auth.uid(),'ai-v2',now());
insert into public.fm_memories(id,user_id,body,kind)
  select md5('benchmark-memory-'||i)::uuid,auth.uid(),'課題'||i,'long' from generate_series(1,300) i;
insert into public.fm_tasks(id,user_id,title)
  select md5('benchmark-task-'||i)::uuid,auth.uid(),'提出'||i from generate_series(1,8) i;
insert into public.fm_memory_embeddings(memory_id,user_id,model,embedding)
  select md5('benchmark-memory-'||i)::uuid,auth.uid(),'sample',
    array(select sin((i*157+j)*0.011*j)::real from generate_series(1,1536) j)::extensions.vector
  from generate_series(1,300) i;
insert into public.fm_task_embeddings(task_id,user_id,model,embedding)
  select md5('benchmark-task-'||i)::uuid,auth.uid(),'sample',
    array(select cos((i*239+j)*0.019*j)::real from generate_series(1,1536) j)::extensions.vector
  from generate_series(1,8) i;
analyze public.fm_memory_embeddings;
analyze public.fm_task_embeddings;
create temporary table elapsed (mode text, ms numeric);
grant insert, select on elapsed to authenticated;
do $$
declare
  tasks uuid[] := array(select md5('benchmark-task-'||i)::uuid from generate_series(1,8) i);
  started timestamptz; scenario text; amount int;
begin
  foreach scenario in array array['cosine-1','cosine-8','links-8'] loop
    if scenario = 'links-8' then
      insert into public.fm_task_memory_links(user_id,task_id,memory_id,position,score)
        select auth.uid(),tasks[t],md5('benchmark-memory-'||(t*5+m))::uuid,m,100-m
        from generate_series(1,8) t cross join generate_series(1,5) m;
    end if;
    amount := case when scenario = 'cosine-1' then 1 else 8 end;
    set local role authenticated;
    for k in 1..33 loop
      started := clock_timestamp();
      if (select count(*) from public.fm_related_task_memories(tasks[1:amount],'{}','sample',16)) <> 16
        then raise exception '検索結果の不足'; end if;
      if k > 3 then
        insert into elapsed values (scenario,extract(epoch from (clock_timestamp()-started))*1000);
      end if;
    end loop;
    reset role;
  end loop;
end $$;
select mode,round(percentile_cont(0.5) within group (order by ms)::numeric,2) as median_ms,
  round(percentile_cont(0.95) within group (order by ms)::numeric,2) as p95_ms from elapsed group by mode order by mode;
rollback;
