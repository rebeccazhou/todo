-- Run only with the migration in a rollback-only transaction. No HTTP dispatch.
do $$
declare w uuid:=gen_random_uuid(); owner_id uuid:=gen_random_uuid(); ea uuid:=gen_random_uuid();
 t uuid:=gen_random_uuid(); private_task uuid:=gen_random_uuid(); pending_task uuid:=gen_random_uuid(); late_private uuid:=gen_random_uuid();
 dispatch uuid; job jsonb; stamp timestamptz; result jsonb;
begin
 insert into auth.users(id,email) values(owner_id,owner_id||'@example.invalid'),(ea,ea||'@example.invalid');
 insert into public.workspaces(id,owner_id,last_rollover) values(w,owner_id,date_trunc('week',now() at time zone 'America/New_York')::date);
 insert into public.workspace_members values(w,owner_id,'owner','Test owner'),(w,ea,'assistant','Test EA');
 insert into public.workspace_categories(workspace_id,id,label) values(w,'test','Test');
 insert into public.slack_connections values(w,'T'||replace(w::text,'-',''),'C123',true);
 perform set_config('request.jwt.claim.sub',owner_id::text,true);
 result:=public.task_command(w,'create',jsonb_build_object('id',t,'text','Shared task','category','test','visibility','shared','notes','Details'));
 select updated_at into stamp from public.todos where id=t;
 if not exists(select 1 from todo_private.slack_task_posts where task_id=t) then raise exception 'Shared task was not queued'; end if;
 perform public.task_command(w,'create',jsonb_build_object('id',private_task,'text','Private task','category','test','visibility','private'));
 if exists(select 1 from todo_private.slack_task_posts where task_id=private_task) then raise exception 'Private task leaked to queue'; end if;
 if public.slack_sync_job('claim',t,gen_random_uuid()) is not null then raise exception 'Forged dispatch was accepted'; end if;
 select dispatch_token into dispatch from todo_private.slack_task_posts where task_id=t;
 job:=public.slack_sync_job('claim',t,dispatch);
 if job->'task'->>'assignee'<>'Test owner' or job->'task'->>'notes'<>'Details' then raise exception 'Task context missing'; end if;
 if public.slack_sync_job('claim',t,dispatch) is not null then raise exception 'Duplicate worker claimed the task'; end if;
 if (select updated_at from public.todos where id=t) is distinct from stamp then raise exception 'Slack bookkeeping broke optimistic task edits'; end if;
 begin
   perform public.task_command(w,'patch',jsonb_build_object('id',t,'visibility','private','expected_updated_at',stamp));
   raise exception 'TEST FAILED: privacy changed during a Slack post';
 exception when others then if sqlerrm like 'TEST FAILED:%' then raise; end if; end;
 perform public.task_command(w,'patch',jsonb_build_object('id',t,'due_date','2026-12-10','expected_updated_at',stamp));
 perform public.slack_sync_job('finish',t,(job->>'lease_token')::uuid,'{"ts":"1796241468.283109","url":"https://example.slack.com/archives/C123/p1796241468283109"}');
 if (select state from todo_private.slack_task_posts where task_id=t)<>'pending' then raise exception 'Edit during delivery was lost'; end if;
 select dispatch_token into dispatch from todo_private.slack_task_posts where task_id=t;
 job:=public.slack_sync_job('claim',t,dispatch);
 if job->>'message_ts'<>'1796241468.283109' or job->'task'->>'due_date'<>'2026-12-10' then raise exception 'Edit would duplicate a post or lose the due date'; end if;
 perform public.slack_sync_job('finish',t,(job->>'lease_token')::uuid,'{"ts":"1796241468.283109","url":"https://example.slack.com/archives/C123/p1796241468283109"}');
 perform public.task_command(w,'patch',jsonb_build_object('id',t,'visibility','private'));
 if (select discussion_url is not null from public.todos where id=t) then raise exception 'Private task retained app discussion link'; end if;
 select dispatch_token into dispatch from todo_private.slack_task_posts where task_id=t;
 job:=public.slack_sync_job('claim',t,dispatch);
 if not (job->>'redacted')::boolean or job->'task'<>'null'::jsonb then raise exception 'Private task contents were sent to the worker'; end if;
 perform public.slack_sync_job('finish',t,(job->>'lease_token')::uuid,'{"ts":"1796241468.283109","url":"https://example.slack.com/archives/C123/p1796241468283109"}');
 perform public.task_command(w,'create',jsonb_build_object('id',late_private,'text','Private before delivery','category','test','visibility','shared'));
 perform public.task_command(w,'patch',jsonb_build_object('id',late_private,'visibility','private'));
 select dispatch_token into dispatch from todo_private.slack_task_posts where task_id=late_private;
 if public.slack_sync_job('claim',late_private,dispatch) is not null then raise exception 'Task made private before delivery was posted'; end if;
 perform set_config('request.jwt.claim.sub',ea::text,true);
 perform public.task_command(w,'create',jsonb_build_object('id',pending_task,'text','Pending proposal','category','test','visibility','shared','owner_id',owner_id,'period','week'));
 if exists(select 1 from todo_private.slack_task_posts where task_id=pending_task) then raise exception 'Unapproved task was posted'; end if;
 if has_function_privilege('anon','public.slack_sync_job(text,uuid,uuid,jsonb)','execute') or
    has_function_privilege('authenticated','public.slack_sync_job(text,uuid,uuid,jsonb)','execute') or
    has_table_privilege('authenticated','todo_private.slack_task_posts','select') then raise exception 'Client can impersonate delivery worker'; end if;
end $$;
select 'PASS: shared/private defaults, dispatch security, concurrency, stable message, privacy redaction, proposal moderation, timestamp preservation' as result;
