-- Additive migration. Existing tasks stay private; original IDs and history fields survive.
create or replace function public.set_updated_at() returns trigger language plpgsql set search_path='' as $$
begin new.updated_at = clock_timestamp(); return new; end $$;
create schema if not exists todo_private;
revoke all on schema todo_private from public, anon;
grant usage on schema todo_private to authenticated;
-- Recovery snapshot of the original task rows; never exposed through the Data API.
create table todo_private.todos_before_workspace as select * from public.todos;
revoke all on table todo_private.todos_before_workspace from public,anon,authenticated;

create table public.workspaces (
 id uuid primary key default gen_random_uuid(), name text not null default 'Workspace',
 owner_id uuid not null, timezone text not null default 'America/New_York',
 last_rollover date, created_at timestamptz not null default now()
);
create table public.workspace_members (
 workspace_id uuid not null references public.workspaces(id), user_id uuid not null,
 role text not null check(role in ('owner','assistant')), display_name text not null,
 primary key(workspace_id,user_id)
);
create table public.workspace_invitations (
 id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id),
 email text not null, token_hash text not null unique, created_by uuid not null,
 expires_at timestamptz not null default now()+interval '7 days', accepted_at timestamptz, revoked_at timestamptz
);
create table public.workspace_categories (
 workspace_id uuid not null references public.workspaces(id), id text not null,
 label text not null, abbreviation text not null default '', sort_order integer not null default 0,
 archived boolean not null default false, primary key(workspace_id,id)
);
alter table public.todos
 add column workspace_id uuid references public.workspaces(id),
 add column owner_id uuid,
 add column status text not null default 'todo' check(status in ('backlog','todo','progress','waiting','complete')),
 add column visibility text not null default 'private' check(visibility in ('private','shared')),
 add column due_date date, add column notes text not null default '',
 add column supporting_links jsonb not null default '[]' check(jsonb_typeof(supporting_links)='array'),
 add column discussion_url text,
 add column attention_to uuid, add column attention_by uuid, add column attention_note text,
 add column approval text not null default 'accepted' check(approval in ('accepted','pending','dismissed')),
 add column review_week date, add column scheduled_week date, add column completion_review_week date,
 add column deleted_at timestamptz, add column legacy_period text;
alter table public.todos drop constraint todos_period_check;
alter table public.todos add constraint todos_period_check check(period in ('week','future','backlog'));
-- Keep attribution even if an auth account is removed.
alter table public.todos drop constraint if exists todos_user_id_fkey;
create table public.task_proposals (
 id uuid primary key default gen_random_uuid(), task_id uuid not null references public.todos(id),
 proposed_by uuid not null, period text not null check(period in ('week','future','backlog')),
 state text not null default 'pending' check(state in ('pending','accepted','dismissed')),
 created_at timestamptz not null default now(), resolved_at timestamptz
);
create unique index one_pending_proposal on public.task_proposals(task_id) where state='pending';
create table public.task_activity (
 id bigint generated always as identity primary key, task_id uuid not null references public.todos(id),
 actor_id uuid, event text not null, changes jsonb not null default '{}', created_at timestamptz not null default now()
);
create index todos_workspace_owner on public.todos(workspace_id,owner_id);
create index todos_creator on public.todos(user_id);
create index task_activity_task on public.task_activity(task_id,created_at);
create index proposals_task on public.task_proposals(task_id);
create index members_user on public.workspace_members(user_id);

-- One workspace per existing account, with no task sharing during migration.
insert into public.workspaces(owner_id) select user_id from public.todos union select user_id from public.preferences;
insert into public.workspace_members
 select w.id,w.owner_id,'owner',coalesce(nullif(u.raw_user_meta_data->>'display_name',''),nullif(u.raw_user_meta_data->>'full_name',''),initcap(split_part(split_part(u.email,'@',1),'.',1)),'Owner')
 from public.workspaces w left join auth.users u on u.id=w.owner_id;
update public.workspaces set last_rollover=date_trunc('week',now() at time zone timezone)::date;
alter table public.todos disable trigger todos_set_updated_at;
update public.todos t set workspace_id=w.id,owner_id=t.user_id,
 status=case when t.completed then 'complete' when t.period='future' then 'backlog' else 'todo' end,
 legacy_period=t.period,
 period=case when t.period='future' and not t.completed then 'backlog' else t.period end,
 scheduled_week=case when t.period='week' then w.last_rollover when t.completed then w.last_rollover+7 else null end
 from public.workspaces w where w.owner_id=t.user_id;
alter table public.todos enable trigger todos_set_updated_at;
alter table public.todos alter column workspace_id set not null;
alter table public.todos alter column owner_id set not null;
insert into public.workspace_categories(workspace_id,id,label,abbreviation,sort_order,archived)
 select w.id,c.id,c.label,c.abbr,c.pos,c.archived from public.workspaces w cross join
 (values ('soft-services','Soft Services','SS',0,false),('idea-farm','Idea Farm','IF',1,true),
 ('sephora','Sephora','SP',2,true),('offhours','Offhours','OH',3,true),
 ('personal','Personal','PS',4,false),('cooking','Cooking','CK',5,false)) c(id,label,abbr,pos,archived);
insert into public.workspace_categories(workspace_id,id,label)
 select distinct workspace_id,category,category from public.todos on conflict do nothing;
alter table public.preferences add column view_mode text not null default 'list' check(view_mode in ('list','board')),
 add column owner_filter text not null default 'mine',
 add column sort_by text not null default 'manual', add column sort_desc boolean not null default false;

-- Authorization lookups live outside the exposed schema. No user-editable claims authorize access.
create function todo_private.is_member(w uuid) returns boolean language sql stable security definer set search_path=''
 as $$ select exists(select 1 from public.workspace_members where workspace_id=w and user_id=auth.uid()) $$;
create function todo_private.is_owner(w uuid) returns boolean language sql stable security definer set search_path=''
 as $$ select exists(select 1 from public.workspace_members where workspace_id=w and user_id=auth.uid() and role='owner') $$;
create function todo_private.can_read(t public.todos) returns boolean language sql stable security definer set search_path=''
 as $$ select auth.uid() is not null and todo_private.is_member(t.workspace_id) and (t.visibility='shared' or t.owner_id=auth.uid()) $$;
revoke all on all functions in schema todo_private from public,anon;
grant execute on function todo_private.is_member(uuid),todo_private.is_owner(uuid),todo_private.can_read(public.todos) to authenticated;

alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.workspace_categories enable row level security;
alter table public.workspace_invitations enable row level security;
alter table public.task_proposals enable row level security;
alter table public.task_activity enable row level security;
create policy workspace_read on public.workspaces for select to authenticated using(todo_private.is_member(id));
create policy members_read on public.workspace_members for select to authenticated using(todo_private.is_member(workspace_id));
create policy categories_read on public.workspace_categories for select to authenticated using(todo_private.is_member(workspace_id));
create policy invitations_read on public.workspace_invitations for select to authenticated using(todo_private.is_owner(workspace_id));
drop policy if exists "Todos are private" on public.todos;
create policy task_read on public.todos for select to authenticated using(todo_private.can_read(todos) and deleted_at is null);
create policy proposal_read on public.task_proposals for select to authenticated
 using(exists(select 1 from public.todos t where t.id=task_id));
create policy activity_read on public.task_activity for select to authenticated
 using(exists(select 1 from public.todos t where t.id=task_id));
-- All task mutations go through checked RPCs. Old full-list delete/upsert clients fail closed.
revoke insert,update,delete on public.todos from authenticated,anon;
grant select on public.workspaces,public.workspace_members,public.workspace_categories,public.workspace_invitations,public.task_proposals,public.task_activity to authenticated;

-- Idempotent, timezone-aware rollover. Serialize on workspace, including after missed Mondays.
create function todo_private.rollover(w uuid) returns void language plpgsql security definer set search_path='' as $$
declare current_week date; last_week date; t public.todos;
begin
 if not todo_private.is_member(w) then raise exception 'Workspace access denied'; end if;
 select date_trunc('week',now() at time zone timezone)::date,last_rollover into current_week,last_week from public.workspaces where id=w for update;
 if last_week is not null and current_week<=last_week then return; end if;
 for t in select * from public.todos where workspace_id=w and not completed and deleted_at is null and approval='accepted'
   and period in ('week','future') and review_week is null for update loop
   if t.scheduled_week<current_week or (t.scheduled_week is null and t.period='week') then
     update public.todos set review_week=current_week where id=t.id;
   elsif t.scheduled_week=current_week and t.period='future' then
     update public.todos set period='week' where id=t.id;
   end if;
   insert into public.task_activity(task_id,event,changes) values(t.id,'Monday rollover',jsonb_build_object('week',current_week));
 end loop;
 update public.workspaces set last_rollover=current_week where id=w;
end $$;

create function todo_private.task_command(w uuid, action text, payload jsonb) returns jsonb
 language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); t public.todos; old_task public.todos; target uuid; p public.task_proposals;
 current_week date; links jsonb; new_period text; new_owner uuid; result jsonb; k text;
begin
 if actor is null or not todo_private.is_member(w) then raise exception 'Workspace access denied'; end if;
 perform todo_private.rollover(w);
 select date_trunc('week',now() at time zone timezone)::date into current_week from public.workspaces where id=w;
 if action='create' then
   -- Retrying a client-generated ID after a lost response must not duplicate a task.
   select * into t from public.todos where id=(payload->>'id')::uuid;
   if t.id is not null then
     if t.workspace_id=w and t.user_id=actor and t.deleted_at is null and todo_private.can_read(t) then return jsonb_build_object('task',to_jsonb(t)); end if;
     raise exception 'Task ID is unavailable';
   end if;
   new_owner:=coalesce((payload->>'owner_id')::uuid,actor);
   if not exists(select 1 from public.workspace_members where workspace_id=w and user_id=new_owner) then raise exception 'Choose a workspace member'; end if;
   if coalesce(payload->>'visibility','shared')='private' and new_owner<>actor then raise exception 'Share a task before delegating'; end if;
   new_period:=coalesce(payload->>'period','week');
   if not exists(select 1 from public.workspace_categories where workspace_id=w and id=coalesce(payload->>'category','soft-services') and not archived) then raise exception 'Choose an active category'; end if;
   insert into public.todos(id,workspace_id,user_id,owner_id,text,category,period,visibility,status,sort_order,notes,supporting_links,scheduled_week,approval)
   values(coalesce((payload->>'id')::uuid,gen_random_uuid()),w,actor,new_owner,trim(payload->>'text'),coalesce(payload->>'category','soft-services'),new_period,
   coalesce(payload->>'visibility','shared'),case when new_period='backlog' then 'backlog' else 'todo' end,
   coalesce((payload->>'sort_order')::integer,0),coalesce(payload->>'notes',''),coalesce(payload->'supporting_links','[]'),
   case when new_period='backlog' then null else current_week+case when new_period='future' then 7 else 0 end end,
   case when not todo_private.is_owner(w) and new_owner<>actor and new_period<>'backlog' then 'pending' else 'accepted' end)
   returning * into t;
   if t.text is null or t.text='' then raise exception 'Task name is required'; end if;
   if t.approval='pending' then
     insert into public.task_proposals(task_id,proposed_by,period) values(t.id,actor,new_period);
   end if;
 else
   select * into t from public.todos where id=(payload->>'id')::uuid and workspace_id=w and deleted_at is null for update;
   if t.id is null or not todo_private.can_read(t) then raise exception 'Task not found'; end if;
   if payload ? 'expected_updated_at' and (payload->>'expected_updated_at')::timestamptz is distinct from t.updated_at then
     raise exception 'Task changed on another device. Refresh and try again.' using errcode='40001';
   end if;
   old_task:=t;
   if action='patch' then
     if t.approval<>'accepted' then raise exception 'Review this proposal first'; end if;
     for k in select jsonb_object_keys(payload) loop
       if k not in ('id','expected_updated_at','text','category','period','owner_id','status','visibility','due_date','notes','supporting_links','discussion_url','sort_order') then raise exception 'Unsupported field: %',k; end if;
     end loop;
     if payload ? 'period' and (payload->>'period' is distinct from t.period or t.review_week is not null) and t.owner_id<>actor and not todo_private.is_owner(w) then
       insert into public.task_proposals(task_id,proposed_by,period) values(t.id,actor,payload->>'period')
       on conflict(task_id) where state='pending' do update set period=excluded.period,proposed_by=actor,created_at=now();
       insert into public.task_activity(task_id,actor_id,event,changes) values(t.id,actor,'Rescheduling proposed',jsonb_build_object('period',payload->>'period'));
       return jsonb_build_object('task',to_jsonb(t),'proposed',true);
     end if;
     if payload ? 'owner_id' then
       new_owner:=(payload->>'owner_id')::uuid;
       if not todo_private.is_owner(w) and new_owner<>t.owner_id then raise exception 'Only the workspace owner can delegate existing tasks'; end if;
       if not exists(select 1 from public.workspace_members where workspace_id=w and user_id=new_owner) then raise exception 'Choose a workspace member'; end if;
       if t.visibility='private' and new_owner<>t.owner_id then raise exception 'Share a task before delegating'; end if;
       t.owner_id:=new_owner;
       if t.owner_id<>old_task.owner_id then t.period:='backlog'; t.review_week:=null; t.scheduled_week:=null; end if;
     end if;
     if payload ? 'visibility' then
       if old_task.owner_id<>actor then raise exception 'Only the task owner can change visibility'; end if;
       t.visibility:=payload->>'visibility';
       if t.visibility='private' and t.discussion_url is not null then raise exception 'Unlink the Slack discussion before making this task private'; end if;
       if t.visibility='private' then t.attention_to:=null; t.attention_by:=null; t.attention_note:=null; end if;
     end if;
     if payload ? 'period' then
       t.period:=payload->>'period'; t.review_week:=null;
       t.scheduled_week:=case when t.period='backlog' then null else current_week+case when t.period='future' then 7 else 0 end end;
     end if;
     if payload ? 'status' then
       t.status:=payload->>'status'; t.completed:=t.status='complete';
       if t.completed and not old_task.completed then t.completion_review_week:=t.review_week; end if;
       if not t.completed and old_task.completed and not (payload ? 'period') then t.review_week:=t.completion_review_week; t.completion_review_week:=null; end if;
       t.completed_at:=case when t.completed then coalesce(t.completed_at,now()) else null end;
       if t.completed then t.review_week:=null; end if;
     end if;
     if payload ? 'text' then t.text:=trim(payload->>'text'); if t.text='' then raise exception 'Task name is required'; end if; end if;
     if payload ? 'category' then
       if not exists(select 1 from public.workspace_categories where workspace_id=w and id=payload->>'category' and not archived) then raise exception 'Choose an active category'; end if;
       t.category:=payload->>'category';
     end if;
     if payload ? 'due_date' then t.due_date:=nullif(payload->>'due_date','')::date; end if;
     if payload ? 'notes' then t.notes:=payload->>'notes'; end if;
     if payload ? 'supporting_links' then t.supporting_links:=payload->'supporting_links'; end if;
     if payload ? 'discussion_url' then
       t.discussion_url:=nullif(payload->>'discussion_url','');
       if t.discussion_url is not null and exists(select 1 from public.slack_connections where workspace_id=w and channel_id<>split_part(t.discussion_url,'/',5)) then raise exception 'Use your configured private EA channel for discussions'; end if;
     end if;
     if t.visibility='private' and t.discussion_url is not null then raise exception 'Share the task before linking Slack'; end if;
     if payload ? 'sort_order' then t.sort_order:=(payload->>'sort_order')::integer; end if;
   elsif action='attention' then
     if t.visibility<>'shared' or t.approval<>'accepted' then raise exception 'Share and accept the task before requesting attention'; end if;
     target:=(payload->>'attention_to')::uuid;
     if target=actor or not exists(select 1 from public.workspace_members where workspace_id=w and user_id=target) then raise exception 'Choose another workspace member'; end if;
     if trim(coalesce(payload->>'attention_note',''))='' then raise exception 'Describe the input needed'; end if;
     t.attention_to:=target; t.attention_by:=actor; t.attention_note:=left(payload->>'attention_note',500);
   elsif action='resolve_attention' then
     if actor is distinct from t.attention_to and actor is distinct from t.attention_by then raise exception 'Only the recipient or requester can resolve this request'; end if;
     t.attention_to:=null; t.attention_by:=null; t.attention_note:=null;
   elsif action='review' then
     if t.owner_id<>actor and not todo_private.is_owner(w) then raise exception 'Only the task owner can approve'; end if;
     select * into p from public.task_proposals where task_id=t.id and state='pending' for update;
     if p.id is null then raise exception 'No pending proposal'; end if;
     if payload->>'decision'='dismiss' then
       if t.approval='pending' then t.approval:='dismissed'; end if;
       update public.task_proposals set state='dismissed',resolved_at=now() where id=p.id;
     else
       t.approval:='accepted'; t.period:=coalesce(payload->>'period',p.period); t.review_week:=null;
       if payload ? 'owner_id' then
         if not todo_private.is_owner(w) then raise exception 'Only the workspace owner can delegate'; end if;
         t.owner_id:=(payload->>'owner_id')::uuid;
         if t.visibility<>'shared' or not exists(select 1 from public.workspace_members where workspace_id=w and user_id=t.owner_id) then raise exception 'Invalid delegation'; end if;
       end if;
       t.scheduled_week:=case when t.period='backlog' then null else current_week+case when t.period='future' then 7 else 0 end end;
       update public.task_proposals set state='accepted',resolved_at=now() where id=p.id;
     end if;
   elsif action='delete' then
     if t.owner_id<>actor and not todo_private.is_owner(w) then raise exception 'Only the owner can remove this task'; end if;
     t.deleted_at:=now();
   else raise exception 'Unknown action'; end if;
   update public.todos set text=t.text,category=t.category,owner_id=t.owner_id,period=t.period,status=t.status,
    completed=t.completed,completed_at=t.completed_at,visibility=t.visibility,due_date=t.due_date,notes=t.notes,
    supporting_links=t.supporting_links,discussion_url=t.discussion_url,attention_to=t.attention_to,
    attention_by=t.attention_by,attention_note=t.attention_note,approval=t.approval,review_week=t.review_week,
    scheduled_week=t.scheduled_week,completion_review_week=t.completion_review_week,sort_order=t.sort_order,deleted_at=t.deleted_at where id=t.id returning * into t;
 end if;
 if jsonb_array_length(t.supporting_links)>30 then raise exception 'Maximum 30 supporting links'; end if;
 for links in select value from jsonb_array_elements(t.supporting_links) loop
   if coalesce(links->>'url','') !~ '^https?://[^[:space:]]+$' then raise exception 'Use an http or https supporting link'; end if;
 end loop;
 if t.discussion_url is not null and t.discussion_url !~ '^https://[a-zA-Z0-9-]+\.slack\.com/archives/[A-Z0-9]+/p[0-9]+(\?[^[:space:]]*)?$' then raise exception 'Use a Slack message or thread URL'; end if;
 insert into public.task_activity(task_id,actor_id,event,changes)
 values(t.id,actor,case
  when action='create' then 'Task created'
  when action='attention' then 'Attention requested'
  when action='resolve_attention' then 'Attention resolved'
  when action='review' then 'Proposal reviewed'
  when action='delete' then 'Task removed'
  when t.owner_id is distinct from old_task.owner_id then 'Ownership changed'
  when t.status is distinct from old_task.status then case when t.completed then 'Task completed' else 'Status changed' end
  when t.period is distinct from old_task.period or t.review_week is distinct from old_task.review_week then 'Weekly focus changed'
  else 'Task updated' end,
 case when action='create' then '{}'::jsonb else (select coalesce(jsonb_object_agg(n.key,jsonb_build_object('from',o.value,'to',n.value)),'{}')
 from jsonb_each(to_jsonb(t)) n join jsonb_each(to_jsonb(old_task)) o using(key) where n.value is distinct from o.value and n.key<>'updated_at') end);
 return jsonb_build_object('task',to_jsonb(t));
end $$;

create function public.task_command(w uuid, action text, payload jsonb default '{}') returns jsonb
 language sql security invoker set search_path='' as $$ select todo_private.task_command(w,action,payload) $$;
create function public.rollover_workspace(w uuid) returns void language sql security invoker set search_path=''
 as $$ select todo_private.rollover(w) $$;

-- Membership administration and emailed-address-bound invitation links.
create function todo_private.workspace_command(w uuid, action text, payload jsonb) returns jsonb
 language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); token text; invitation public.workspace_invitations; target uuid; category jsonb;
begin
 if actor is null then raise exception 'Sign in first'; end if;
 if action='accept_invite' then
   select * into invitation from public.workspace_invitations
    where token_hash=encode(sha256(convert_to(payload->>'token','UTF8')),'hex') for update;
   if invitation.id is null or invitation.revoked_at is not null or invitation.accepted_at is not null or invitation.expires_at<now()
    or lower(invitation.email) is distinct from (select lower(email) from auth.users where id=actor) then raise exception 'Invitation is invalid, expired, or for another email'; end if;
   insert into public.workspace_members values(invitation.workspace_id,actor,'assistant',coalesce(nullif(trim(payload->>'display_name'),''),'Assistant')) on conflict do nothing;
   update public.workspace_invitations set accepted_at=now() where id=invitation.id;
   return jsonb_build_object('workspace_id',invitation.workspace_id);
 end if;
 if action='create_workspace' then
   if not exists(select 1 from auth.users where id=actor) or exists(select 1 from public.workspace_members where user_id=actor) then raise exception 'Use your existing workspace'; end if;
   insert into public.workspaces(owner_id,last_rollover) values(actor,date_trunc('week',now() at time zone 'America/New_York')::date) returning id into w;
   insert into public.workspace_members values(w,actor,'owner',coalesce(nullif(trim(payload->>'display_name'),''),'Owner'));
   insert into public.workspace_categories(workspace_id,id,label,abbreviation,sort_order) values
    (w,'soft-services','Soft Services','SS',0),(w,'personal','Personal','PS',1),(w,'cooking','Cooking','CK',2);
   return jsonb_build_object('workspace_id',w);
 end if;
 if not todo_private.is_owner(w) then raise exception 'Workspace owner access required'; end if;
 if action='invite' then
   if trim(coalesce(payload->>'email','')) !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'Enter an email address'; end if;
   token:=gen_random_uuid()::text||gen_random_uuid()::text;
   insert into public.workspace_invitations(workspace_id,email,token_hash,created_by)
    values(w,lower(trim(payload->>'email')),encode(sha256(convert_to(token,'UTF8')),'hex'),actor) returning * into invitation;
   return jsonb_build_object('token',token,'id',invitation.id);
 elsif action='revoke_invite' then
   update public.workspace_invitations set revoked_at=now() where id=(payload->>'id')::uuid and workspace_id=w;
 elsif action='remove_member' then
   target:=(payload->>'user_id')::uuid;
   if target=actor then raise exception 'Cannot remove the workspace owner'; end if;
   delete from public.workspace_members where workspace_id=w and user_id=target and role='assistant';
 elsif action='category' then
   insert into public.workspace_categories(workspace_id,id,label,abbreviation,sort_order,archived)
   values(w,payload->>'id',payload->>'label',coalesce(payload->>'abbreviation',''),coalesce((payload->>'sort_order')::integer,0),coalesce((payload->>'archived')::boolean,false))
   on conflict(workspace_id,id) do update set label=excluded.label,abbreviation=excluded.abbreviation,sort_order=excluded.sort_order,archived=excluded.archived;
 elsif action='timezone' then
   if not exists(select 1 from pg_timezone_names where name=payload->>'timezone') then raise exception 'Use an IANA timezone'; end if;
   update public.workspaces set timezone=payload->>'timezone' where id=w;
 elsif action='rename' then
   update public.workspace_members set display_name=left(trim(payload->>'display_name'),60) where workspace_id=w and user_id=actor;
 else raise exception 'Unknown action'; end if;
 return '{}'::jsonb;
end $$;
create function public.workspace_command(w uuid, action text, payload jsonb default '{}') returns jsonb
 language sql security invoker set search_path='' as $$ select todo_private.workspace_command(w,action,payload) $$;
revoke all on function public.task_command(uuid,text,jsonb),public.rollover_workspace(uuid),public.workspace_command(uuid,text,jsonb) from public,anon;
revoke all on function todo_private.task_command(uuid,text,jsonb),todo_private.rollover(uuid),todo_private.workspace_command(uuid,text,jsonb) from public,anon;
grant execute on function public.task_command(uuid,text,jsonb),public.rollover_workspace(uuid),public.workspace_command(uuid,text,jsonb),
 todo_private.task_command(uuid,text,jsonb),todo_private.rollover(uuid),todo_private.workspace_command(uuid,text,jsonb) to authenticated;

-- Slack stores links and identity mappings only. Bot tokens and signing secrets are Edge secrets.
alter table public.todos add column slack_post_token uuid;
create table public.slack_connections (
 workspace_id uuid primary key references public.workspaces(id), team_id text not null unique,
 channel_id text not null, notifications boolean not null default false
);
create table public.slack_identities (
 workspace_id uuid not null references public.workspaces(id), user_id uuid not null,
 team_id text not null, slack_user_id text not null,
 primary key(workspace_id,user_id), unique(team_id,slack_user_id)
);
create table public.slack_shortcut_contexts (
 id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id),
 user_id uuid not null, source_url text not null, created_at timestamptz not null default now(), task_id uuid
);
alter table public.slack_connections enable row level security;
alter table public.slack_identities enable row level security;
alter table public.slack_shortcut_contexts enable row level security;
create policy slack_connection_read on public.slack_connections for select to authenticated using(todo_private.is_member(workspace_id));
create policy slack_identity_read on public.slack_identities for select to authenticated using(todo_private.is_owner(workspace_id));
grant select on public.slack_connections,public.slack_identities to authenticated;
grant all on public.slack_connections,public.slack_identities,public.slack_shortcut_contexts to service_role;

-- A pending Slack post locks visibility until the server confirms success or failure.
create function todo_private.guard_slack_post() returns trigger language plpgsql set search_path='' as $$
begin
 if old.slack_post_token is not null and (new.visibility<>old.visibility or new.discussion_url is distinct from old.discussion_url)
  and new.slack_post_token is not null then raise exception 'Wait for the Slack post to finish before changing visibility or discussion'; end if;
 return new;
end $$;
create trigger guard_slack_post before update on public.todos for each row execute function todo_private.guard_slack_post();
revoke all on function todo_private.guard_slack_post() from public,anon,authenticated;

-- Extend the member administration dispatcher without widening its authorization.
alter function todo_private.workspace_command(uuid,text,jsonb) rename to workspace_base_command;
create function todo_private.workspace_command(w uuid, action text, payload jsonb) returns jsonb
 language plpgsql security definer set search_path='' as $$
declare target uuid;
begin
 if action<>'slack_config' then return todo_private.workspace_base_command(w,action,payload); end if;
 if not todo_private.is_owner(w) then raise exception 'Workspace owner access required'; end if;
 target:=coalesce((payload->>'user_id')::uuid,auth.uid());
 if not exists(select 1 from public.workspace_members where workspace_id=w and user_id=target) then raise exception 'Choose a workspace member'; end if;
 if coalesce(payload->>'team_id','') !~ '^T[A-Z0-9]+$' or coalesce(payload->>'channel_id','') !~ '^[CG][A-Z0-9]+$' or coalesce(payload->>'slack_user_id','') !~ '^[UW][A-Z0-9]+$' then raise exception 'Use Slack workspace, private channel, and member IDs'; end if;
 insert into public.slack_connections(workspace_id,team_id,channel_id) values(w,payload->>'team_id',payload->>'channel_id')
 on conflict(workspace_id) do update set team_id=excluded.team_id,channel_id=excluded.channel_id;
 insert into public.slack_identities values(w,target,payload->>'team_id',payload->>'slack_user_id')
 on conflict(workspace_id,user_id) do update set team_id=excluded.team_id,slack_user_id=excluded.slack_user_id;
 return '{}'::jsonb;
end $$;
-- SQL-language wrappers bind function OIDs; recreate this one after renaming the implementation.
create or replace function public.workspace_command(w uuid, action text, payload jsonb default '{}') returns jsonb
 language sql security invoker set search_path='' as $$ select todo_private.workspace_command(w,action,payload) $$;
revoke all on function todo_private.workspace_command(uuid,text,jsonb),todo_private.workspace_base_command(uuid,text,jsonb) from public,anon;
grant execute on function todo_private.workspace_command(uuid,text,jsonb) to authenticated;
revoke all on function todo_private.workspace_base_command(uuid,text,jsonb) from authenticated;

create function todo_private.discussion_command(task uuid, action text, token uuid default null, url text default null) returns jsonb
 language plpgsql security definer set search_path='' as $$
declare t public.todos; config public.slack_connections; nonce uuid;
begin
 select * into t from public.todos where id=task and deleted_at is null for update;
 if t.id is null or not todo_private.can_read(t) or t.visibility<>'shared' or t.approval<>'accepted' then raise exception 'Shared task access required'; end if;
 if action='reserve' then
   if t.discussion_url is not null then return jsonb_build_object('url',t.discussion_url); end if;
   if t.slack_post_token is not null then raise exception 'A Slack conversation is already being started'; end if;
   select * into config from public.slack_connections where workspace_id=t.workspace_id;
   if config.workspace_id is null then raise exception 'Connect Slack in workspace settings first'; end if;
   nonce:=gen_random_uuid(); update public.todos set slack_post_token=nonce where id=t.id;
   return jsonb_build_object('token',nonce,'text',t.text,'channel',config.channel_id,'team',config.team_id);
 elsif token is not null and token=t.slack_post_token then
   if action='finish' then
     if url !~ '^https://[a-zA-Z0-9-]+\.slack\.com/archives/[A-Z0-9]+/p[0-9]+(\?[^[:space:]]*)?$' then raise exception 'Invalid Slack URL'; end if;
     update public.todos set discussion_url=url,slack_post_token=null where id=t.id;
     insert into public.task_activity(task_id,actor_id,event) values(t.id,auth.uid(),'Slack discussion linked');
   elsif action='abort' then update public.todos set slack_post_token=null where id=t.id;
   else raise exception 'Unknown discussion action'; end if;
   return '{}'::jsonb;
 end if;
 raise exception 'Invalid Slack reservation';
end $$;
create function public.discussion_command(task uuid, action text, token uuid default null, url text default null) returns jsonb
 language sql security invoker set search_path='' as $$ select todo_private.discussion_command(task,action,token,url) $$;
revoke all on function todo_private.discussion_command(uuid,text,uuid,text),public.discussion_command(uuid,text,uuid,text) from public,anon;
grant execute on function todo_private.discussion_command(uuid,text,uuid,text),public.discussion_command(uuid,text,uuid,text) to authenticated;

-- Called only by the signed-request Edge Function. Revalidate membership on every submission.
create function todo_private.slack_task_command(team text, slack_user text, action text, payload jsonb) returns jsonb
 language plpgsql security definer set search_path='' as $$
declare identity_row public.slack_identities; context public.slack_shortcut_contexts; result jsonb; old_sub text; t public.todos;
begin
 select i.* into identity_row from public.slack_identities i join public.workspace_members m using(workspace_id,user_id)
  join public.slack_connections c using(workspace_id,team_id) where i.team_id=team and i.slack_user_id=slack_user;
 if identity_row.user_id is null then raise exception 'Ask the workspace owner to connect your Slack account'; end if;
 old_sub:=current_setting('request.jwt.claim.sub',true);
 perform set_config('request.jwt.claim.sub',identity_row.user_id::text,true);
 if action='context' then
   if coalesce(payload->>'source_url','') !~ '^https://[a-zA-Z0-9-]+\.slack\.com/archives/' then raise exception 'Invalid Slack source'; end if;
   insert into public.slack_shortcut_contexts(workspace_id,user_id,source_url) values(identity_row.workspace_id,identity_row.user_id,payload->>'source_url') returning * into context;
   result:=jsonb_build_object('context_id',context.id,'members',(select jsonb_agg(jsonb_build_object('id',user_id,'name',display_name)) from public.workspace_members where workspace_id=identity_row.workspace_id),
   'categories',(select jsonb_agg(jsonb_build_object('id',id,'name',label)) from public.workspace_categories where workspace_id=identity_row.workspace_id and not archived));
 elsif action in ('create','link') then
   select * into context from public.slack_shortcut_contexts where id=(payload->>'context_id')::uuid and workspace_id=identity_row.workspace_id and user_id=identity_row.user_id for update;
   if context.id is null or context.created_at<now()-interval '30 minutes' then raise exception 'Reopen the message shortcut; this form expired'; end if;
   if context.task_id is not null then
     select * into t from public.todos where id=context.task_id;
     if not todo_private.can_read(t) or t.visibility<>'shared' or t.deleted_at is not null then raise exception 'Task unavailable'; end if;
     result:=jsonb_build_object('task',jsonb_build_object('id',t.id));
   elsif action='create' then
     result:=todo_private.task_command(identity_row.workspace_id,'create',
      (payload-'context_id')||jsonb_build_object('category',coalesce(payload->>'category',(select id from public.workspace_categories where workspace_id=identity_row.workspace_id and not archived order by sort_order limit 1)),'id',context.id,'visibility','shared','supporting_links',jsonb_build_array(jsonb_build_object('label','Original Slack message','url',context.source_url))));
     update public.slack_shortcut_contexts set task_id=(result->'task'->>'id')::uuid where id=context.id;
   else
     select * into t from public.todos where id=(payload->>'id')::uuid and workspace_id=identity_row.workspace_id;
     if t.id is null or not todo_private.can_read(t) or t.visibility<>'shared' then raise exception 'Shared task not found'; end if;
     result:=todo_private.task_command(identity_row.workspace_id,'patch',jsonb_build_object('id',t.id,'supporting_links',t.supporting_links||jsonb_build_array(jsonb_build_object('label','Original Slack message','url',context.source_url))));
     update public.slack_shortcut_contexts set task_id=t.id where id=context.id;
   end if;
 else raise exception 'Unknown Slack action'; end if;
 perform set_config('request.jwt.claim.sub',coalesce(old_sub,''),true);
 return result;
end $$;
create function public.slack_task_command(team text, slack_user text, action text, payload jsonb default '{}') returns jsonb
 language sql security invoker set search_path='' as $$ select todo_private.slack_task_command(team,slack_user,action,payload) $$;
revoke all on function public.slack_task_command(text,text,text,jsonb),todo_private.slack_task_command(text,text,text,jsonb) from public,anon,authenticated;
grant usage on schema todo_private to service_role;
grant execute on function public.slack_task_command(text,text,text,jsonb),todo_private.slack_task_command(text,text,text,jsonb) to service_role;

-- Removing an authentication account also revokes live membership, without deleting tasks.
create function todo_private.revoke_deleted_account() returns trigger language plpgsql security definer set search_path='' as $$
begin delete from public.workspace_members where user_id=old.id; return old; end $$;
revoke all on function todo_private.revoke_deleted_account() from public,anon,authenticated;
create trigger todo_revoke_deleted_account after delete on auth.users for each row execute function todo_private.revoke_deleted_account();
