-- A member may hand off a task they own; existing shared-task and membership checks still apply.
do $$
declare definition text; old_rule text := $old$if not todo_private.is_owner(w) and new_owner<>t.owner_id then raise exception 'Only the workspace owner can delegate existing tasks'; end if;$old$;
begin
 select pg_get_functiondef('todo_private.task_command(uuid,text,jsonb)'::regprocedure) into definition;
 if position(old_rule in definition)=0 then raise exception 'Task assignment rule changed; review before applying this migration'; end if;
 definition:=replace(definition,old_rule,$new$if not todo_private.is_owner(w) and t.owner_id<>actor and new_owner<>t.owner_id then raise exception 'Only the task owner or workspace owner can reassign this task'; end if;$new$);
 execute definition;
end $$;
