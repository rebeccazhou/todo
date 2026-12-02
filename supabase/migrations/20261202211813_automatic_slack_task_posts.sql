create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;
alter table public.todos add column slack_managed boolean not null default false;

-- Delivery credentials and leases never enter the exposed task schema.
create table todo_private.slack_task_posts (
 task_id uuid primary key references public.todos(id) on delete cascade,
 workspace_id uuid not null references public.workspaces(id),
 team_id text not null, channel_id text not null,
 revision bigint not null default 1, posted_revision bigint not null default 0,
 state text not null default 'pending' check (state in ('pending','working','synced','error','uncertain')),
 dispatch_token uuid not null default gen_random_uuid(), lease_token uuid, lease_revision bigint,
 lease_until timestamptz, next_attempt_at timestamptz not null default now(),
 message_ts text, message_url text, attempts integer not null default 0, last_error text
);
alter table todo_private.slack_task_posts enable row level security;
revoke all on todo_private.slack_task_posts from public, anon, authenticated;
create index slack_task_posts_pending on todo_private.slack_task_posts(next_attempt_at) where state in ('pending','error','working');

create function todo_private.dispatch_slack_tasks() returns void language plpgsql security definer set search_path='' as $$
declare job todo_private.slack_task_posts;
begin
 -- A lost first-post response must be recovered deliberately, not reposted.
 update todo_private.slack_task_posts set state=case when message_ts is null then 'uncertain' else 'error' end,
   last_error='Delivery was interrupted',next_attempt_at=now()
 where state='working' and lease_until<now();
 for job in select * from todo_private.slack_task_posts
   where state in ('pending','error') and next_attempt_at<=now()
   order by next_attempt_at limit 10 for update skip locked loop
   update todo_private.slack_task_posts set dispatch_token=gen_random_uuid(),next_attempt_at=now()+interval '1 minute'
     where task_id=job.task_id returning * into job;
   perform net.http_post(
     url:='https://ippikfbtknoddvumwgil.supabase.co/functions/v1/slack-todo',
     body:=jsonb_build_object('action','sync_queued_task','task_id',job.task_id,'dispatch_token',job.dispatch_token),
     headers:='{"Content-Type":"application/json"}'::jsonb,timeout_milliseconds:=15000);
 end loop;
end $$;
revoke all on function todo_private.dispatch_slack_tasks() from public,anon,authenticated;

create function todo_private.queue_slack_task() returns trigger language plpgsql security definer set search_path='' as $$
declare config public.slack_connections; job todo_private.slack_task_posts; previous_flag text;
begin
 if current_setting('todo.slack_sync_internal',true)='true' then return new; end if;
 select * into config from public.slack_connections where workspace_id=new.workspace_id;
 if config.workspace_id is null or not config.notifications then return new; end if;
 select * into job from todo_private.slack_task_posts where task_id=new.id;
 if tg_op='UPDATE' and job.state='uncertain' and old.slack_post_token is not null and new.slack_post_token is null then
   -- Existing explicit recovery controls can adopt the delivered message or retry.
   if new.discussion_url is not null then
     if new.discussion_url !~ ('^https://[a-zA-Z0-9-]+\.slack\.com/archives/'||job.channel_id||'/p[0-9]{16,}$') then raise exception 'Use the posted task message in the configured Slack channel'; end if;
     update todo_private.slack_task_posts set message_url=new.discussion_url,
       message_ts=regexp_replace(split_part(new.discussion_url,'/p',2),'([0-9]{6})$','.\1'),
       state='pending',lease_token=null,lease_until=null,next_attempt_at=now()+interval '2 seconds'
       where task_id=new.id;
   else
     update todo_private.slack_task_posts set state='pending',lease_token=null,lease_until=null,
       next_attempt_at=now()+interval '2 seconds' where task_id=new.id;
   end if;
   return new;
 end if;
 if tg_op='UPDATE' and
   (new.text,new.category,new.period,new.owner_id,new.status,new.visibility,new.due_date,new.notes,new.supporting_links,new.attention_to,new.attention_note,new.approval,new.deleted_at,new.scheduled_week,new.review_week)
   is not distinct from
   (old.text,old.category,old.period,old.owner_id,old.status,old.visibility,old.due_date,old.notes,old.supporting_links,old.attention_to,old.attention_note,old.approval,old.deleted_at,old.scheduled_week,old.review_week)
 then return new; end if;
 if job.task_id is null then
   if new.visibility<>'shared' or new.approval<>'accepted' or new.deleted_at is not null then return new; end if;
   -- Turning this on does not backfill existing tasks into the channel.
   if tg_op='UPDATE' and old.visibility='shared' and old.approval='accepted' then return new; end if;
   insert into todo_private.slack_task_posts(task_id,workspace_id,team_id,channel_id,next_attempt_at)
     values(new.id,new.workspace_id,config.team_id,config.channel_id,now()+interval '2 seconds');
   previous_flag:=current_setting('todo.slack_sync_internal',true);
   perform set_config('todo.slack_sync_internal','true',true);
   update public.todos set slack_managed=true where id=new.id;
   perform set_config('todo.slack_sync_internal',coalesce(previous_flag,''),true);
 else
   update todo_private.slack_task_posts set revision=revision+1,
     state=case when state in ('working','uncertain') then state else 'pending' end,
     next_attempt_at=now()+interval '2 seconds' where task_id=new.id;
 end if;
 return new;
end $$;
revoke all on function todo_private.queue_slack_task() from public,anon,authenticated;
create trigger queue_slack_task after insert or update on public.todos for each row execute function todo_private.queue_slack_task();

-- Internal Slack bookkeeping must not make ordinary task edits appear stale.
create function todo_private.preserve_slack_sync_timestamp() returns trigger language plpgsql set search_path='' as $$
begin
 if current_setting('todo.slack_sync_internal',true)='true' then new.updated_at:=old.updated_at; end if;
 return new;
end $$;
revoke all on function todo_private.preserve_slack_sync_timestamp() from public,anon,authenticated;
create trigger zz_slack_sync_timestamp before update on public.todos for each row execute function todo_private.preserve_slack_sync_timestamp();

create function todo_private.slack_sync_job(action text, task uuid, token uuid, payload jsonb) returns jsonb
 language plpgsql security definer set search_path='' as $$
declare t public.todos; job todo_private.slack_task_posts; nonce uuid; redact boolean; details jsonb; next_state text; previous_flag text;
begin
 -- Follow the same lock order as task edits (task, then outbox).
 select * into t from public.todos where id=task for update;
 select * into job from todo_private.slack_task_posts where task_id=task for update;
 if job.task_id is null then return null; end if;
 previous_flag:=current_setting('todo.slack_sync_internal',true);
 perform set_config('todo.slack_sync_internal','true',true);
 if action='claim' then
   if token is distinct from job.dispatch_token or job.state not in ('pending','error') then
     perform set_config('todo.slack_sync_internal',coalesce(previous_flag,''),true); return null;
   end if;
   if not exists(select 1 from public.slack_connections where workspace_id=job.workspace_id and notifications and team_id=job.team_id and channel_id=job.channel_id) then
     perform set_config('todo.slack_sync_internal',coalesce(previous_flag,''),true); return null;
   end if;
   redact:=t.visibility<>'shared' or t.approval<>'accepted' or t.deleted_at is not null;
   if redact and job.message_ts is null then
     update todo_private.slack_task_posts set state='synced',posted_revision=revision,last_error=null where task_id=task;
     perform set_config('todo.slack_sync_internal',coalesce(previous_flag,''),true); return null;
   end if;
   nonce:=gen_random_uuid();
   update todo_private.slack_task_posts set state='working',lease_token=nonce,lease_revision=revision,
     lease_until=now()+interval '2 minutes',attempts=attempts+1 where task_id=task;
   update public.todos set slack_post_token=nonce where id=task;
   if not redact then
     details:=to_jsonb(t)||jsonb_build_object(
       'assignee',(select display_name from public.workspace_members where workspace_id=t.workspace_id and user_id=t.owner_id),
       'assignee_slack_id',(select slack_user_id from public.slack_identities where workspace_id=t.workspace_id and user_id=t.owner_id and team_id=job.team_id),
       'creator',(select display_name from public.workspace_members where workspace_id=t.workspace_id and user_id=t.user_id),
       'category_label',(select label from public.workspace_categories where workspace_id=t.workspace_id and id=t.category),
       'attention_name',(select display_name from public.workspace_members where workspace_id=t.workspace_id and user_id=t.attention_to));
   end if;
   perform set_config('todo.slack_sync_internal',coalesce(previous_flag,''),true);
   return jsonb_build_object('task_id',task,'lease_token',nonce,'team',job.team_id,'channel',job.channel_id,
     'message_ts',job.message_ts,'task',details,'redacted',redact,'removed',t.deleted_at is not null);
 end if;
 if token is distinct from job.lease_token or job.state<>'working' then raise exception 'Invalid Slack delivery lease'; end if;
 if action='finish' then
   if coalesce(payload->>'ts','') !~ '^[0-9]+\.[0-9]{6}$' or
     coalesce(payload->>'url','') !~ ('^https://[a-zA-Z0-9-]+\.slack\.com/archives/'||job.channel_id||'/p[0-9]{16,}$') or
     split_part(payload->>'url','/p',2)<>replace(payload->>'ts','.','') or
     (job.message_ts is not null and job.message_ts is distinct from payload->>'ts') then raise exception 'Invalid posted Slack message'; end if;
   update todo_private.slack_task_posts set message_ts=payload->>'ts',message_url=payload->>'url',
     posted_revision=lease_revision,state=case when revision>lease_revision then 'pending' else 'synced' end,
     lease_token=null,lease_until=null,last_error=null,next_attempt_at=now()+interval '2 seconds' where task_id=task;
   update public.todos set slack_post_token=null,
     discussion_url=case when visibility='shared' and approval='accepted' and deleted_at is null then payload->>'url' else null end where id=task;
 elsif action='fail' then
   next_state:=case when coalesce((payload->>'uncertain')::boolean,false) and job.message_ts is null then 'uncertain' else 'error' end;
   update todo_private.slack_task_posts set state=next_state,last_error=left(payload->>'error',200),lease_until=null,
     next_attempt_at=now()+make_interval(secs=>least(300,15*job.attempts)) where task_id=task;
   if next_state<>'uncertain' then update public.todos set slack_post_token=null where id=task; end if;
 else raise exception 'Unknown Slack delivery action'; end if;
 perform set_config('todo.slack_sync_internal',coalesce(previous_flag,''),true);
 return '{}'::jsonb;
end $$;
create function public.slack_sync_job(action text, task uuid, token uuid default null, payload jsonb default '{}') returns jsonb
 language sql security invoker set search_path='' as $$ select todo_private.slack_sync_job(action,task,token,payload) $$;
revoke all on function todo_private.slack_sync_job(text,uuid,uuid,jsonb),public.slack_sync_job(text,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function todo_private.slack_sync_job(text,uuid,uuid,jsonb),public.slack_sync_job(text,uuid,uuid,jsonb) to service_role;

-- Making an automatically posted task private clears its app discussion link.
-- The queue then redacts only the bot's task details, preserving human replies.
do $$
declare definition text; original text:=$before$if t.visibility='private' and t.discussion_url is not null then raise exception 'Unlink the Slack discussion before making this task private'; end if;$before$;
begin
 select pg_get_functiondef('todo_private.task_command(uuid,text,jsonb)'::regprocedure) into definition;
 if position(original in definition)=0 then raise exception 'Task privacy guard changed; review before applying'; end if;
 execute replace(definition,original,$after$if t.visibility='private' and t.discussion_url is not null then
   if exists(select 1 from todo_private.slack_task_posts where task_id=t.id and message_ts is not null) then t.discussion_url:=null;
   else raise exception 'Unlink the Slack discussion before making this task private'; end if;
 end if;$after$);
end $$;

select cron.schedule('todo-slack-task-sync','5 seconds','select todo_private.dispatch_slack_tasks()');
