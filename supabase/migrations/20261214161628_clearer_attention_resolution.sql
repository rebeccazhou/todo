-- Taking an attention item is an explicit, atomic ownership and scheduling action.
do $$
declare definition text; marker text := $old$   elsif action='resolve_attention' then$old$;
begin
 select pg_get_functiondef('todo_private.task_command(uuid,text,jsonb)'::regprocedure) into definition;
 if position(marker in definition)=0 then raise exception 'Attention command changed; review before applying'; end if;
 definition:=replace(definition,marker,$new$   elsif action='add_to_my_tasks' then
     if t.approval<>'accepted' or t.completed then raise exception 'Choose an active, accepted task'; end if;
     if t.owner_id<>actor and not todo_private.is_owner(w) then raise exception 'Ask the task owner to reassign this task'; end if;
     if t.owner_id<>actor and t.visibility<>'shared' then raise exception 'Share a task before reassigning'; end if;
     if t.attention_to is not null and actor is distinct from t.attention_to and actor is distinct from t.attention_by then raise exception 'Only the recipient or requester can clear this request'; end if;
     t.owner_id:=actor; t.period:='week'; t.scheduled_week:=current_week; t.review_week:=null;
     t.attention_to:=null; t.attention_by:=null; t.attention_note:=null;
   elsif action='resolve_attention' then$new$);
 definition:=replace(definition,$old$  when action='resolve_attention' then 'Attention resolved'$old$,
   $new$  when action='add_to_my_tasks' and old_task.attention_to is not null then 'Attention resolved'
  when action='resolve_attention' then 'Attention resolved'$new$);
 execute definition;
end $$;
