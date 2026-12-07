-- Rollback-only fixture; apply the migration inside the same transaction first.
do $$
declare w uuid:=gen_random_uuid(); owner uuid:=gen_random_uuid(); ea uuid:=gen_random_uuid();
 t uuid:=gen_random_uuid(); stamp timestamptz; done timestamptz; before_task jsonb; after_task jsonb;
begin
 insert into auth.users(id,email) values(owner,owner||'@example.invalid'),(ea,ea||'@example.invalid');
 insert into public.workspaces(id,owner_id,last_rollover) values(w,owner,date_trunc('week',now() at time zone 'America/New_York')::date);
 insert into public.workspace_members values(w,owner,'owner','Test owner'),(w,ea,'assistant','Test assistant');
 insert into public.workspace_categories(workspace_id,id,label) values(w,'test','Test');
 perform set_config('request.jwt.claim.sub',owner::text,true);
 perform public.task_command(w,'create',jsonb_build_object('id',t,'text','Completed task','category','test','notes','Keep this note','supporting_links','[{"url":"https://example.com/brief","label":"Brief"}]'::jsonb));
 begin
  perform public.task_command(w,'archive',jsonb_build_object('id',t));
  raise exception 'TEST FAILED: active task archived';
 exception when others then if sqlerrm like 'TEST FAILED:%' then raise; end if; end;
 perform public.task_command(w,'patch',jsonb_build_object('id',t,'status','complete'));
 select completed_at,updated_at,to_jsonb(x) into done,stamp,before_task from public.todos x where id=t;
 begin
  perform public.task_command(w,'archive',jsonb_build_object('id',t,'expected_updated_at',stamp-interval '1 day'));
  raise exception 'TEST FAILED: stale archive allowed';
 exception when serialization_failure then null; end;
 perform set_config('request.jwt.claim.sub',ea::text,true);
 begin
  perform public.task_command(w,'archive',jsonb_build_object('id',t));
  raise exception 'TEST FAILED: assistant archived another owner task';
 exception when others then if sqlerrm like 'TEST FAILED:%' then raise; end if; end;
 perform set_config('request.jwt.claim.sub',owner::text,true);
 perform public.task_command(w,'archive',jsonb_build_object('id',t,'expected_updated_at',stamp));
 select to_jsonb(x) into after_task from public.todos x where id=t;
 if after_task->>'archived_at' is null or (after_task->>'completed_at')::timestamptz<>done then raise exception 'Archive lost completion time'; end if;
 if (before_task-'archived_at'-'updated_at') is distinct from (after_task-'archived_at'-'updated_at') then raise exception 'Archive changed task contents'; end if;
 if not exists(select 1 from public.task_activity where task_id=t and event='Task archived') then raise exception 'Archive activity missing'; end if;
 perform public.task_command(w,'patch',jsonb_build_object('id',t,'status','progress'));
 if exists(select 1 from public.todos where id=t and archived_at is not null) then raise exception 'Reopening retained archive marker'; end if;
 perform public.task_command(w,'patch',jsonb_build_object('id',t,'status','complete'));
 if exists(select 1 from public.todos where id=t and archived_at is not null) then raise exception 'Recompletion skipped fourteen-day window'; end if;
 begin
  perform public.task_command(w,'patch',jsonb_build_object('id',t,'archived_at',now()));
  raise exception 'TEST FAILED: unchecked archive patch accepted';
 exception when others then if sqlerrm like 'TEST FAILED:%' then raise; end if; end;
end $$;
select 'PASS: ownership, completion guard, concurrency, preserved content/date, audit, reopening and recompletion' as result;
