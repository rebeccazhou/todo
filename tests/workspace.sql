-- Run after the migration inside a transaction; the runner must ROLLBACK.
-- Fixtures are independent of real tasks and never commit.
insert into public.workspaces(id,owner_id,last_rollover) values('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',date_trunc('week',now() at time zone 'America/New_York')::date);
insert into public.workspace_members values
 ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','owner','Test owner'),
 ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000002','assistant','Test EA');
insert into public.workspace_categories values('10000000-0000-0000-0000-000000000001','test','Test','T',0,false);
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
do $$ declare w uuid:='10000000-0000-0000-0000-000000000001'; result jsonb; begin
 result:=public.task_command(w,'create','{"id":"30000000-0000-0000-0000-000000000001","text":"PRIVATE FIXTURE","category":"test","visibility":"private"}');
 perform public.task_command(w,'create','{"id":"30000000-0000-0000-0000-000000000002","text":"SHARED FIXTURE","category":"test","visibility":"shared"}');
 begin perform public.task_command(w,'patch','{"id":"30000000-0000-0000-0000-000000000001","owner_id":"20000000-0000-0000-0000-000000000002"}'); raise exception 'TEST FAILED: private delegation allowed'; exception when others then if sqlerrm like 'TEST FAILED:%' then raise; end if; end;
 begin perform public.discussion_command('30000000-0000-0000-0000-000000000001','reserve'); raise exception 'TEST FAILED: private Slack allowed'; exception when others then if sqlerrm like 'TEST FAILED:%' then raise; end if; end;
 begin update public.todos set text='BYPASS' where id='30000000-0000-0000-0000-000000000001'; raise exception 'TEST FAILED: direct task mutation allowed'; exception when insufficient_privilege then null; end;
 perform public.task_command(w,'patch',jsonb_build_object('id','30000000-0000-0000-0000-000000000002','notes','Concurrent edit'));
 -- now() is transaction stable; the update trigger below is replaced with clock_timestamp by migration.
end $$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000002',true);
do $$ declare w uuid:='10000000-0000-0000-0000-000000000001'; result jsonb; begin
 if exists(select 1 from public.todos where text='PRIVATE FIXTURE') then raise exception 'Private task leaked'; end if;
 if exists(select 1 from public.task_activity where task_id='30000000-0000-0000-0000-000000000001') then raise exception 'Private history leaked'; end if;
 begin perform public.task_command(w,'patch','{"id":"30000000-0000-0000-0000-000000000001","text":"ATTACK"}'); raise exception 'TEST FAILED: private API access allowed'; exception when others then if sqlerrm like 'TEST FAILED:%' then raise; end if; end;
 begin perform public.workspace_command(w,'invite','{"email":"attack@example.com"}'); raise exception 'TEST FAILED: EA admin allowed'; exception when others then if sqlerrm like 'TEST FAILED:%' then raise; end if; end;
 perform public.task_command(w,'create','{"id":"30000000-0000-0000-0000-000000000003","text":"PROPOSAL FIXTURE","category":"test","owner_id":"20000000-0000-0000-0000-000000000001","period":"week"}');
 if (select approval from public.todos where id='30000000-0000-0000-0000-000000000003')<>'pending' then raise exception 'Proposal bypass'; end if;
 begin perform public.task_command(w,'patch','{"id":"30000000-0000-0000-0000-000000000003","status":"progress"}'); raise exception 'TEST FAILED: board activates proposal'; exception when others then if sqlerrm like 'TEST FAILED:%' then raise; end if; end;
 result:=public.task_command(w,'patch','{"id":"30000000-0000-0000-0000-000000000002","period":"future"}');
 if result->>'proposed'<>'true' or (select period from public.todos where id='30000000-0000-0000-0000-000000000002')<>'week' then raise exception 'Rescheduling approval bypass'; end if;
 perform public.task_command(w,'create','{"id":"30000000-0000-0000-0000-000000000004","text":"EA OWN FIXTURE","category":"test"}');
 perform public.task_command(w,'attention','{"id":"30000000-0000-0000-0000-000000000004","attention_to":"20000000-0000-0000-0000-000000000001","attention_note":"Choose a hotel"}');
 if (select owner_id from public.todos where id='30000000-0000-0000-0000-000000000004')<>'20000000-0000-0000-0000-000000000002' then raise exception 'Attention changed ownership'; end if;
end $$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
do $$ declare w uuid:='10000000-0000-0000-0000-000000000001'; old_stamp timestamptz; begin
 perform public.task_command(w,'review','{"id":"30000000-0000-0000-0000-000000000003","period":"future"}');
 if (select approval from public.todos where id='30000000-0000-0000-0000-000000000003')<>'accepted' then raise exception 'Approval failed'; end if;
 select updated_at into old_stamp from public.todos where id='30000000-0000-0000-0000-000000000002';
 perform public.task_command(w,'patch','{"id":"30000000-0000-0000-0000-000000000002","notes":"Changed"}');
 begin perform public.task_command(w,'patch',jsonb_build_object('id','30000000-0000-0000-0000-000000000002','text','Stale','expected_updated_at',old_stamp)); raise exception 'TEST FAILED: stale edit allowed'; exception when serialization_failure then null; end;
 perform public.task_command(w,'resolve_attention','{"id":"30000000-0000-0000-0000-000000000004"}');
end $$;
reset role;
-- Simulate a missed Monday, without changing the server clock.
update public.workspaces set last_rollover=last_rollover-7 where id='10000000-0000-0000-0000-000000000001';
update public.todos set period='week',scheduled_week=date_trunc('week',now() at time zone 'America/New_York')::date-7 where id='30000000-0000-0000-0000-000000000002';
update public.todos set period='future',scheduled_week=date_trunc('week',now() at time zone 'America/New_York')::date where id='30000000-0000-0000-0000-000000000003';
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
do $$ declare w uuid:='10000000-0000-0000-0000-000000000001'; stamp timestamptz; begin
 perform public.rollover_workspace(w);
 if (select review_week is null from public.todos where id='30000000-0000-0000-0000-000000000002') then raise exception 'Unfinished task not reviewed'; end if;
 if (select period<>'week' or review_week is not null from public.todos where id='30000000-0000-0000-0000-000000000003') then raise exception 'Next week not promoted'; end if;
 select updated_at into stamp from public.todos where id='30000000-0000-0000-0000-000000000002';
 perform public.rollover_workspace(w);
 if (select updated_at<>stamp from public.todos where id='30000000-0000-0000-0000-000000000002') then raise exception 'Rollover not idempotent'; end if;
 perform public.task_command(w,'patch','{"id":"30000000-0000-0000-0000-000000000002","status":"complete"}');
 perform public.task_command(w,'patch','{"id":"30000000-0000-0000-0000-000000000002","status":"todo"}');
 if (select review_week is null from public.todos where id='30000000-0000-0000-0000-000000000002') then raise exception 'Reopening silently recommitted an unreviewed task'; end if;
end $$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000002',true);
do $$ declare result jsonb; begin
 result:=public.task_command('10000000-0000-0000-0000-000000000001','patch','{"id":"30000000-0000-0000-0000-000000000002","period":"week"}');
 if result->>'proposed'<>'true' then raise exception 'EA cleared Monday Review without approval'; end if;
end $$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
select public.workspace_command('10000000-0000-0000-0000-000000000001','remove_member','{"user_id":"20000000-0000-0000-0000-000000000002"}');
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000002',true);
do $$ begin
 if exists(select 1 from public.todos where workspace_id='10000000-0000-0000-0000-000000000001') then raise exception 'Revoked member still reads tasks'; end if;
 begin perform public.task_command('10000000-0000-0000-0000-000000000001','create','{"text":"ATTACK","category":"test"}'); raise exception 'TEST FAILED: revoked member writes'; exception when others then if sqlerrm like 'TEST FAILED:%' then raise; end if; end;
end $$;
reset role;
do $$ begin
 if not exists(select 1 from public.todos where id='30000000-0000-0000-0000-000000000004') then raise exception 'Member removal deleted shared history'; end if;
end $$;
select jsonb_build_object('permissions','passed','privacy','passed','moderation','passed','concurrency','passed','rollover','passed','revocation','passed') as checks;
