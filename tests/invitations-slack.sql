-- Follows tests/workspace.sql in the same rollback-only transaction.
insert into auth.users(id,email) values('20000000-0000-0000-0000-000000000003','todo-invite-test@example.invalid');
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
set local role authenticated;
select set_config('todo.test_invite',(public.workspace_command('10000000-0000-0000-0000-000000000001','invite','{"email":"todo-invite-test@example.invalid"}')->>'token'),true);
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000002',true);
do $$ begin
 begin perform public.workspace_command(null,'accept_invite',jsonb_build_object('token',current_setting('todo.test_invite'))); raise exception 'TEST FAILED: wrong email accepted invitation'; exception when others then if sqlerrm like 'TEST FAILED:%' then raise; end if; end;
end $$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000003',true);
select public.workspace_command(null,'accept_invite',jsonb_build_object('token',current_setting('todo.test_invite'),'display_name','Invited EA'));
do $$ begin
 begin perform public.workspace_command(null,'accept_invite',jsonb_build_object('token',current_setting('todo.test_invite'))); raise exception 'TEST FAILED: invitation reused'; exception when others then if sqlerrm like 'TEST FAILED:%' then raise; end if; end;
end $$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
select public.workspace_command('10000000-0000-0000-0000-000000000001','slack_config','{"team_id":"TTEST123","channel_id":"CTEST123","slack_user_id":"UTEST123","user_id":"20000000-0000-0000-0000-000000000003"}');
do $$ declare reservation jsonb; t uuid:='30000000-0000-0000-0000-000000000002'; begin
 reservation:=public.discussion_command(t,'reserve');
 begin perform public.task_command('10000000-0000-0000-0000-000000000001','patch',jsonb_build_object('id',t,'visibility','private')); raise exception 'TEST FAILED: privacy changed during Slack post'; exception when others then if sqlerrm like 'TEST FAILED:%' then raise; end if; end;
 perform public.discussion_command(t,'finish',(reservation->>'token')::uuid,'https://test.slack.com/archives/CTEST123/p1234567890000001');
 if (select discussion_url is null from public.todos where id=t) then raise exception 'Discussion not linked'; end if;
 begin perform public.slack_task_command('TTEST123','UTEST123','context','{}'); raise exception 'TEST FAILED: client can impersonate Slack'; exception when insufficient_privilege then null; end;
 -- Idempotent task creation after an ambiguous network response.
 perform public.task_command('10000000-0000-0000-0000-000000000001','create','{"id":"30000000-0000-0000-0000-000000000002","text":"duplicate","category":"test"}');
 if (select text from public.todos where id=t)='duplicate' then raise exception 'Retry overwrote a task'; end if;
end $$;
reset role;
set local role service_role;
select set_config('todo.test_context',(public.slack_task_command('TTEST123','UTEST123','context','{"source_url":"https://test.slack.com/archives/CTEST123/p1234567890000000"}')->>'context_id'),true);
select public.slack_task_command('TTEST123','UTEST123','create',jsonb_build_object('context_id',current_setting('todo.test_context'),'text','EDITED SLACK TITLE','owner_id','20000000-0000-0000-0000-000000000001','period','week','category','test'));
select public.slack_task_command('TTEST123','UTEST123','create',jsonb_build_object('context_id',current_setting('todo.test_context'),'text','RETRY SHOULD NOT DUPLICATE','category','test'));
reset role;
do $$ begin
 if (select count(*) from public.todos where text='EDITED SLACK TITLE')<>1 then raise exception 'Slack duplicate or lost title'; end if;
 if (select approval<>'pending' or jsonb_array_length(supporting_links)<>1 from public.todos where text='EDITED SLACK TITLE') then raise exception 'Slack moderation or source failed'; end if;
end $$;
delete from auth.users where id='20000000-0000-0000-0000-000000000003';
do $$ begin
 if exists(select 1 from public.workspace_members where user_id='20000000-0000-0000-0000-000000000003') then raise exception 'Deleted auth account keeps workspace access'; end if;
 if not exists(select 1 from public.todos where text='EDITED SLACK TITLE') then raise exception 'Auth deletion lost task'; end if;
end $$;
select jsonb_build_object('invitations','passed','Slack privacy lock','passed','Slack identity','passed','Slack idempotency','passed','Slack moderation and source','passed','account deletion','passed') as integration_checks;
insert into auth.users(id,email) values('20000000-0000-0000-0000-000000000005','todo-bootstrap-test@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000005',true);
select public.workspace_command(null,'create_workspace','{"display_name":"New owner"}');
do $$ begin
 if not exists(select 1 from public.workspace_members where user_id=auth.uid() and role='owner') then raise exception 'Fresh workspace setup failed'; end if;
 begin perform public.workspace_command(null,'create_workspace','{}'); raise exception 'TEST FAILED: duplicate bootstrap allowed'; exception when others then if sqlerrm like 'TEST FAILED:%' then raise; end if; end;
end $$;
reset role;
select 'All migration, permission, workflow, invitation, Slack and bootstrap checks passed' as result;
