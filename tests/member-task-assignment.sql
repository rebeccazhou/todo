-- Run only within BEGIN / ROLLBACK. These fixtures never contact Slack.
insert into auth.users(id,email) values
 ('20000000-0000-0000-0000-000000000081','handoff-owner@example.invalid'),
 ('20000000-0000-0000-0000-000000000082','handoff-assistant@example.invalid'),
 ('20000000-0000-0000-0000-000000000083','handoff-outsider@example.invalid');
insert into public.workspaces(id,owner_id,last_rollover) values('10000000-0000-0000-0000-000000000081','20000000-0000-0000-0000-000000000081',date_trunc('week',now() at time zone 'America/New_York')::date);
insert into public.workspace_members values
 ('10000000-0000-0000-0000-000000000081','20000000-0000-0000-0000-000000000081','owner','Example owner'),
 ('10000000-0000-0000-0000-000000000081','20000000-0000-0000-0000-000000000082','assistant','Example assistant');
insert into public.workspace_categories values('10000000-0000-0000-0000-000000000081','test','Example','E',0,false);
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000082',true);
do $$ declare w uuid:='10000000-0000-0000-0000-000000000081'; t uuid:='30000000-0000-0000-0000-000000000081'; before_task jsonb; after_task jsonb; result jsonb; begin
 before_task:=public.task_command(w,'create',jsonb_build_object('id',t,'text','Shared handoff fixture','category','test','period','future','visibility','shared'))->'task';
 before_task:=public.task_command(w,'patch',jsonb_build_object('id',t,'status','progress','due_date',current_date+5,'notes','Preserve handoff notes','supporting_links',jsonb_build_array(jsonb_build_object('label','Example reference','url','https://example.invalid/brief'))))->'task';
 begin perform public.task_command(w,'patch',jsonb_build_object('id',t,'owner_id','20000000-0000-0000-0000-000000000083'));raise exception 'TEST FAILED: non-member assignee accepted';exception when others then if sqlerrm like 'TEST FAILED:%' then raise;end if;end;
 after_task:=public.task_command(w,'patch',jsonb_build_object('id',t,'owner_id','20000000-0000-0000-0000-000000000081','expected_updated_at',before_task->>'updated_at'))->'task';
 if after_task->>'owner_id'<>'20000000-0000-0000-0000-000000000081' then raise exception 'Assistant handoff failed';end if;
 if (after_task - array['owner_id','updated_at']) is distinct from (before_task - array['owner_id','updated_at']) then raise exception 'Handoff changed task details or timing';end if;
 begin perform public.task_command(w,'patch',jsonb_build_object('id',t,'owner_id','20000000-0000-0000-0000-000000000082'));raise exception 'TEST FAILED: assistant reassigned another person’s task';exception when others then if sqlerrm like 'TEST FAILED:%' then raise;end if;end;
 perform public.task_command(w,'create','{"id":"30000000-0000-0000-0000-000000000082","text":"Private fixture","category":"test","visibility":"private"}');
 begin perform public.task_command(w,'patch','{"id":"30000000-0000-0000-0000-000000000082","owner_id":"20000000-0000-0000-0000-000000000081"}');raise exception 'TEST FAILED: private task handed off';exception when others then if sqlerrm like 'TEST FAILED:%' then raise;end if;end;
 begin perform public.task_command(w,'patch','{"id":"30000000-0000-0000-0000-000000000082","owner_id":"20000000-0000-0000-0000-000000000081","visibility":"shared"}');raise exception 'TEST FAILED: combined private transfer bypassed separate sharing';exception when others then if sqlerrm like 'TEST FAILED:%' then raise;end if;end;
 result:=public.task_command(w,'create','{"id":"30000000-0000-0000-0000-000000000083","text":"Proposal fixture","category":"test","visibility":"shared","owner_id":"20000000-0000-0000-0000-000000000081","period":"week"}');
 if result->'task'->>'approval'<>'pending' then raise exception 'New weekly task skipped approval';end if;
 begin perform public.task_command(w,'patch','{"id":"30000000-0000-0000-0000-000000000083","owner_id":"20000000-0000-0000-0000-000000000082"}');raise exception 'TEST FAILED: pending proposal ownership changed';exception when others then if sqlerrm like 'TEST FAILED:%' then raise;end if;end;
end $$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000081',true);
do $$ declare r jsonb;begin
 if exists(select 1 from public.todos where id='30000000-0000-0000-0000-000000000082') then raise exception 'Private task leaked to workspace owner';end if;
 r:=public.task_command('10000000-0000-0000-0000-000000000081','patch','{"id":"30000000-0000-0000-0000-000000000081","owner_id":"20000000-0000-0000-0000-000000000082"}');
 if r->'task'->>'owner_id'<>'20000000-0000-0000-0000-000000000082' then raise exception 'Owner could not hand the task back';end if;
end $$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000083',true);
do $$ begin
 begin perform public.task_command('10000000-0000-0000-0000-000000000081','patch','{"id":"30000000-0000-0000-0000-000000000081","owner_id":"20000000-0000-0000-0000-000000000083"}');raise exception 'TEST FAILED: non-member changed assignment';exception when others then if sqlerrm like 'TEST FAILED:%' then raise;end if;end;
end $$;
reset role;
select 'All handoff, privacy, membership, and approval checks passed' as result;
