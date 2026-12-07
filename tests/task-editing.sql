-- Run in a rollback-only transaction. No real accounts, workspaces, or messages are modified.
insert into auth.users(id,email) values ('20000000-0000-0000-0000-000000000071','editing-owner@example.invalid'),('20000000-0000-0000-0000-000000000072','editing-ea@example.invalid');
insert into public.workspaces(id,owner_id,last_rollover) values('10000000-0000-0000-0000-000000000071','20000000-0000-0000-0000-000000000071',date_trunc('week',now() at time zone 'America/New_York')::date);
insert into public.workspace_members values ('10000000-0000-0000-0000-000000000071','20000000-0000-0000-0000-000000000071','owner','Test owner'),('10000000-0000-0000-0000-000000000071','20000000-0000-0000-0000-000000000072','assistant','Test assistant');
insert into public.workspace_categories values('10000000-0000-0000-0000-000000000071','test','Test','T',0,false);
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000071',true);
do $$ declare w uuid:='10000000-0000-0000-0000-000000000071'; task_id uuid:='30000000-0000-0000-0000-000000000071'; result jsonb; due date:=current_date+3; scheduled date; stamp timestamptz; begin
 perform public.task_command(w,'create',jsonb_build_object('id',task_id,'text','Editing fixture','category','test','visibility','shared','period','week'));
 perform public.task_command(w,'patch',jsonb_build_object('id',task_id,'due_date',due,'notes','Keep these notes','discussion_url','https://example.slack.com/archives/C0123/p1234567890123456?thread_ts=1234567890.123456'));
 select scheduled_week,updated_at into scheduled,stamp from public.todos where todos.id=task_id;
 result:=public.task_command(w,'patch',jsonb_build_object('id',task_id,'owner_id','20000000-0000-0000-0000-000000000072','expected_updated_at',stamp));
 if result->'task'->>'period'<>'week' or (result->'task'->>'scheduled_week')::date is distinct from scheduled or (result->'task'->>'due_date')::date<>due or result->'task'->>'notes'<>'Keep these notes' then raise exception 'Delegation lost timing or task details'; end if;
 perform public.task_command(w,'patch',jsonb_build_object('id',task_id,'owner_id','20000000-0000-0000-0000-000000000071'));
 begin perform public.task_command(w,'patch',jsonb_build_object('id',task_id,'discussion_url','https://example.slack.com.evil.invalid/archives/C0123/p1234567890'));raise exception 'TEST FAILED: bad Slack domain accepted';exception when others then if sqlerrm like 'TEST FAILED:%' then raise;end if;end;
 begin perform public.task_command(w,'patch',jsonb_build_object('id',task_id,'notes','Stale edit','expected_updated_at',stamp));raise exception 'TEST FAILED: stale update accepted';exception when sqlstate '40001' then null;end;
end $$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000072',true);
do $$ begin
 begin perform public.task_command('10000000-0000-0000-0000-000000000071','delete','{"id":"30000000-0000-0000-0000-000000000071"}');raise exception 'TEST FAILED: assistant deleted someone else’s task';exception when others then if sqlerrm like 'TEST FAILED:%' then raise;end if;end;
end $$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000071',true);
select public.task_command('10000000-0000-0000-0000-000000000071','delete','{"id":"30000000-0000-0000-0000-000000000071"}')->'task'->>'deleted_at' is not null as soft_deleted;
do $$ begin if exists(select 1 from public.todos where id='30000000-0000-0000-0000-000000000071') then raise exception 'Deleted task is still visible';end if;end $$;
reset role;
do $$ begin if not exists(select 1 from public.todos where id='30000000-0000-0000-0000-000000000071' and deleted_at is not null and notes='Keep these notes') then raise exception 'Soft deletion lost task details';end if;end $$;
