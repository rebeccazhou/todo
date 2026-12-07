-- Explicit early archiving preserves the real completion date and task content.
alter table public.todos add column archived_at timestamptz;
alter table public.todos add constraint todos_archive_requires_completion
 check (archived_at is null or (completed and status='complete'));

create function todo_private.clear_task_archive_on_reopen() returns trigger
 language plpgsql set search_path='' as $$
begin
 if not new.completed or new.status<>'complete' then new.archived_at:=null; end if;
 return new;
end $$;
revoke all on function todo_private.clear_task_archive_on_reopen() from public,anon,authenticated;
create trigger clear_task_archive_on_reopen before update on public.todos
 for each row execute function todo_private.clear_task_archive_on_reopen();

-- Retain the existing authorization, privacy, concurrency and audit logic.
do $$
declare definition text;
begin
 select pg_get_functiondef('todo_private.task_command(uuid,text,jsonb)'::regprocedure) into definition;
 if position($old$   elsif action='delete' then$old$ in definition)=0 or
    position($old$completed=t.completed,completed_at=t.completed_at,visibility=t.visibility$old$ in definition)=0 or
    position($old$  when action='delete' then 'Task removed'$old$ in definition)=0 then
   raise exception 'Task command changed; review before adding archiving';
 end if;
 definition:=replace(definition,$old$   elsif action='delete' then$old$,$new$   elsif action='archive' then
     if t.owner_id<>actor and not todo_private.is_owner(w) then raise exception 'Only the owner can archive this task'; end if;
     if not t.completed or t.status<>'complete' or t.approval<>'accepted' then raise exception 'Complete the task before archiving'; end if;
     t.archived_at:=coalesce(t.archived_at,now());
   elsif action='delete' then$new$);
 definition:=replace(definition,$old$completed=t.completed,completed_at=t.completed_at,visibility=t.visibility$old$,
   $new$completed=t.completed,completed_at=t.completed_at,archived_at=t.archived_at,visibility=t.visibility$new$);
 definition:=replace(definition,$old$  when action='delete' then 'Task removed'$old$,
   $new$  when action='archive' then 'Task archived'
  when action='delete' then 'Task removed'$new$);
 execute definition;
end $$;
