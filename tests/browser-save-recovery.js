async page => {
  page.setDefaultTimeout(10000);
  const check = (value, message) => { if (!value) throw Error(message); };
  const backup = await page.evaluate(() => ({ db: localStorage.getItem('todo-local-preview-v1'), actor: sessionStorage.getItem('todo-preview-actor') }));
  try {
    await page.getByRole('button', { name: 'View as EA', exact: true }).click();
    await page.getByRole('button', { name: 'View as Rebecca', exact: true }).waitFor();
    const result = await page.evaluate(async () => {
      const create = async text => {
        const id = crypto.randomUUID();
        const { error } = await supabaseClient.rpc('task_command', { action: 'create', payload: { id, text, category: 'soft-services', period: 'week', sort_order: 99 } });
        if (error) throw Error(error.message);
        return id;
      };
      const stale = await create('Example removed task');
      await syncFromRemote({ force: true });
      // Another tab deletes a task after this tab read it. Reordering dirties its position.
      await supabaseClient.rpc('task_command', { action: 'delete', payload: { id: stale } });
      state.tasks.unshift(state.tasks.splice(state.tasks.findIndex(t => t.id === stale), 1)[0]);
      state.preferences.ownerFilter = '20000000-0000-0000-0000-000000000001';
      const added = createTask('Example review for Rebecca', 'soft-services', 'week');
      state.tasks.push(added);
      saveTasks();
      await flushRemoteTasks();
      const db = JSON.parse(localStorage.getItem('todo-local-preview-v1'));
      return { saved: db.todos.find(t => t.id === added.id), staleVisible: state.tasks.some(t => t.id === stale), pending: saveRequested };
    });
    check(result.saved?.approval === 'pending', 'A stale deleted row blocked the new task for Rebecca');
    check(!result.staleVisible && !result.pending, 'Removed row or failed save remains stuck');
    await page.reload();
    await page.getByText('Awaiting approval', { exact: true }).first().waitFor();
    check(await page.getByRole('textbox', { name: 'Task name: Example review for Rebecca', exact: true }).count(), 'Proposal missing after reload');
    const race = await page.evaluate(async () => {
      const id = crypto.randomUUID();
      await supabaseClient.rpc('task_command', { action: 'create', payload: { id, text: 'Example concurrent deletion', category: 'soft-services', period: 'week' } });
      await syncFromRemote({ force: true });
      const originalFrom = supabaseClient.from;
      let release, reached;
      const ready = new Promise(resolve => { reached = resolve; });
      const gate = new Promise(resolve => { release = resolve; });
      let held = false;
      supabaseClient.from = (...args) => {
        const query = originalFrom(...args);
        if (args[0] === 'todos' && !held) {
          held = true;
          const originalThen = query.then;
          query.then = resolve => originalThen.call(query, async result => { reached(); await gate; return resolve(result); });
        }
        return query;
      };
      try {
        const read = syncFromRemote({ force: true });
        await ready;
        await deleteTask(state.tasks.find(task => task.id === id));
        release(); await read;
        await new Promise(resolve => setTimeout(resolve, 100));
        return !state.tasks.some(task => task.id === id) && !state.snapshot.has(id);
      } finally { release(); supabaseClient.from = originalFrom; }
    });
    check(race, 'An in-flight read restored a deleted task');
    const second = await page.evaluate(async () => {
      state.preferences.ownerFilter = '20000000-0000-0000-0000-000000000001';
      const task = createTask('Example second review', 'soft-services', 'week');
      state.tasks.unshift(task); saveTasks(); await flushRemoteTasks();
      return !saveRequested && JSON.parse(localStorage.getItem('todo-local-preview-v1')).todos.some(row => row.id === task.id);
    });
    check(second, 'Reordering an awaiting-approval task blocked the next new task');
    const preserved = await page.evaluate(async () => {
      const id = crypto.randomUUID();
      await supabaseClient.rpc('task_command', { action: 'create', payload: { id, text: 'Example original text', category: 'soft-services', period: 'week' } });
      await syncFromRemote({ force: true });
      await supabaseClient.rpc('task_command', { action: 'delete', payload: { id } });
      state.tasks.find(task => task.id === id).text = 'Example unsaved edit';
      saveTasks(); await flushRemoteTasks();
      const kept = saveRequested && state.tasks.find(task => task.id === id)?.text === 'Example unsaved edit';
      // Remove only this fictional fixture so the finally block can reload cleanly.
      state.tasks = state.tasks.filter(task => task.id !== id); state.snapshot.delete(id); saveRequested = false;
      return kept;
    });
    check(preserved, 'Recovery discarded substantive unsaved edits');
    return 'PASS: removed-row recovery, concurrent deletion, pending-proposal ordering, EA creation for Rebecca, reload persistence, and preservation of unsaved edits';
  } finally {
    await page.evaluate(backup => { for (const [storage, key, value] of [[localStorage, 'todo-local-preview-v1', backup.db], [sessionStorage, 'todo-preview-actor', backup.actor]]) { if (value === null) storage.removeItem(key); else storage.setItem(key, value); } }, backup);
    await page.reload();
  }
}
