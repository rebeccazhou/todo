-- Run only inside BEGIN / ROLLBACK. This isolated workspace has no Slack connection.
insert into auth.users(id,email) values
 ('20000000-0000-0000-0000-000000000091','attention-owner@example.invalid'),
 ('20000000-0000-0000-0000-000000000092','attention-assistant@example.invalid'),
 ('20000000-0000-0000-0000-000000000093','attention-other@example.invalid');
insert into public.workspaces(id,owner_id,last_rollover) values('10000000-0000-0000-0000-000000000091','20000000-0000-0000-0000-000000000091',date_trunc('week',now() at time zone 'America/New_York')::date);
insert into public.workspace_members values
 ('10000000-0000-0000-0000-000000000091','20000000-0000-0000-0000-000000000091','owner','Example owner'),
 ('10000000-0000-0000-0000-000000000091','20000000-0000-0000-0000-000000000092','assistant','Example assistant'),
 ('10000000-0000-0000-0000-000000000091','20000000-0000-0000-0000-000000000093','assistant','Other member');
insert into public.workspace_categories values('10000000-0000-0000-0000-000000000091','test','Example','E',0,false);
insert into public.todos(id,workspace_id,user_id,owner_id,text,category,visibility,period,status,review_week,scheduled_week,notes,supporting_links,due_date) values
 ('30000000-0000-0000-0000-000000000091','10000000-0000-0000-0000-000000000091','20000000-0000-0000-0000-000000000092','20000000-0000-0000-0000-000000000092','Review request fixture','test','shared','future','waiting',date_trunc('week',now())::date,current_date-7,'Preserve context','[{"label":"Example reference","url":"https://example.invalid/brief"}]',current_date+3),
 ('30000000-0000-0000-0000-000000000092','10000000-0000-0000-0000-000000000091','20000000-0000-0000-0000-000000000092','20000000-0000-0000-0000-000000000092','Active request fixture','test','shared','backlog','todo',null,null,'Preserve context','[]',null),
 ('30000000-0000-0000-0000-000000000093','10000000-0000-0000-0000-000000000091','20000000-0000-0000-0000-000000000091','20000000-0000-0000-0000-000000000091','Owner task fixture','test','shared','week','todo',null,current_date,'','[]',null);
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000092',true);
select public.task_command('10000000-0000-0000-0000-000000000091','attention','{"id":"30000000-0000-0000-0000-000000000091","attention_to":"20000000-0000-0000-0000-000000000091","attention_note":"Choose the preferred option"}')->>'proposed';
select public.task_command('10000000-0000-0000-0000-000000000091','attention','{"id":"30000000-0000-0000-0000-000000000092","attention_to":"20000000-0000-0000-0000-000000000091","attention_note":"Please take this task"}')->>'proposed';
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000093',true);
do $$ begin
 begin perform public.task_command('10000000-0000-0000-0000-000000000091','resolve_attention','{"id":"30000000-0000-0000-0000-000000000091"}');raise exception 'TEST FAILED: unrelated member cleared request';exception when others then if sqlerrm like 'TEST FAILED:%' then raise;end if;end;
 begin perform public.task_command('10000000-0000-0000-0000-000000000091','add_to_my_tasks','{"id":"30000000-0000-0000-0000-000000000091"}');raise exception 'TEST FAILED: unrelated member took task';exception when others then if sqlerrm like 'TEST FAILED:%' then raise;end if;end;
end $$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000091',true);
do $$ declare w uuid:='10000000-0000-0000-0000-000000000091'; before_task jsonb; after_task jsonb; result jsonb; begin
 select to_jsonb(t) into before_task from public.todos t where id='30000000-0000-0000-0000-000000000091';
 after_task:=public.task_command(w,'resolve_attention','{"id":"30000000-0000-0000-0000-000000000091"}')->'task';
 if (before_task-array['attention_to','attention_by','attention_note','updated_at']) is distinct from (after_task-array['attention_to','attention_by','attention_note','updated_at']) then raise exception 'Clearing input changed task assignment or schedule';end if;
 if not exists(select 1 from public.task_activity where task_id='30000000-0000-0000-0000-000000000091' and event='Attention resolved' and changes->'attention_note'->>'from'='Choose the preferred option') then raise exception 'Resolved request context was lost';end if;
 after_task:=public.task_command(w,'add_to_my_tasks','{"id":"30000000-0000-0000-0000-000000000091"}')->'task';
 if after_task->>'owner_id'<>auth.uid()::text or after_task->>'period'<>'week' or after_task->>'review_week' is not null or (after_task->>'scheduled_week')::date<>date_trunc('week',now() at time zone 'America/New_York')::date then raise exception 'Resolved task did not enter my This Week';end if;
 if (before_task-array['attention_to','attention_by','attention_note','owner_id','period','scheduled_week','review_week','updated_at']) is distinct from (after_task-array['attention_to','attention_by','attention_note','owner_id','period','scheduled_week','review_week','updated_at']) then raise exception 'Taking task lost notes or other details';end if;
 after_task:=public.task_command(w,'add_to_my_tasks','{"id":"30000000-0000-0000-0000-000000000092"}')->'task';
 if after_task->>'attention_to' is not null or after_task->>'attention_note' is not null or after_task->>'owner_id'<>auth.uid()::text then raise exception 'Active request was not taken and cleared atomically';end if;
 if not exists(select 1 from public.task_activity where task_id='30000000-0000-0000-0000-000000000092' and event='Attention resolved' and changes->'attention_note'->>'from'='Please take this task') then raise exception 'Taking request lost request history';end if;
 perform public.task_command(w,'attention','{"id":"30000000-0000-0000-0000-000000000093","attention_to":"20000000-0000-0000-0000-000000000092","attention_note":"Input only"}');
end $$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000092',true);
do $$ begin
 begin perform public.task_command('10000000-0000-0000-0000-000000000091','add_to_my_tasks','{"id":"30000000-0000-0000-0000-000000000093"}');raise exception 'TEST FAILED: input request bypassed assignment permission';exception when others then if sqlerrm like 'TEST FAILED:%' then raise;end if;end;
end $$;
reset role;
select 'Attention clearing, explicit ownership, scheduling, history, and permissions passed' as result;
