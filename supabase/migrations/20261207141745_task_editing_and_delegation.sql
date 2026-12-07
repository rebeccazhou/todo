-- Keep delegation in the same weekly slot and validate Slack links without double escaping.
do $$
declare definition text; old_line text;
begin
 select pg_get_functiondef('todo_private.task_command(uuid,text,jsonb)'::regprocedure) into definition;
 select line into old_line from regexp_split_to_table(definition,E'\n') line
  where line like ' if t.discussion_url is not null and t.discussion_url !~ %';
 if old_line is null or position($old$if t.owner_id<>old_task.owner_id then t.period:='backlog'; t.review_week:=null; t.scheduled_week:=null; end if;$old$ in definition)=0 then
  raise exception 'Task command changed; review before updating delegation';
 end if;
 definition:=replace(definition,old_line,$new$ if t.discussion_url is not null and t.discussion_url !~ '^https://[a-zA-Z0-9-]+[.]slack[.]com/archives/[A-Z0-9]+/p[0-9]+([?][^[:space:]]*)?$' then raise exception 'Use a Slack message or thread URL'; end if;$new$);
 definition:=replace(definition,$old$if t.owner_id<>old_task.owner_id then t.period:='backlog'; t.review_week:=null; t.scheduled_week:=null; end if;$old$,
  $new$-- Changing assignee preserves the task's timing and review state.$new$);
 execute definition;
end $$;
