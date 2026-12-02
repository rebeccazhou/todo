-- The test runner captures original_todos BEFORE applying the migration.
do $$ begin
 if exists (
  select id,user_id,text,category,period,completed,completed_at,created_at,updated_at,sort_order from original_todos
  except select id,user_id,text,category,legacy_period,completed,completed_at,created_at,updated_at,sort_order from public.todos
 ) then raise exception 'Original task fields changed during migration'; end if;
 if (select count(*) from original_todos)<>(select count(*) from public.todos) then raise exception 'Task count changed during migration'; end if;
 if exists(select 1 from original_todos o join public.todos t using(id) where t.period<>case when o.period='future' and not o.completed then 'backlog' else o.period end) then raise exception 'Legacy scheduling migration is incorrect'; end if;
 if exists(select 1 from public.todos where visibility<>'private' or owner_id<>user_id) then raise exception 'Migration shared or reassigned an existing task'; end if;
 if exists(select 1 from public.workspace_categories where id in ('sephora','idea-farm','offhours') and not archived) then raise exception 'Required category not archived'; end if;
 if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname in ('workspaces','workspace_members','workspace_categories','workspace_invitations','task_proposals','task_activity','slack_connections','slack_identities','slack_shortcut_contexts') and not c.relrowsecurity) then raise exception 'New public table missing RLS'; end if;
 if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('task_command','workspace_command','discussion_command','slack_task_command','rollover_workspace') and p.prosecdef) then raise exception 'Public RPC unexpectedly SECURITY DEFINER'; end if;
end $$;
select jsonb_build_object('original_rows',(select count(*) from original_todos),'unchanged_original_fields',true,'existing_private',true,'category_archives',true,'RLS_on_new_tables',true) as preservation_check;
