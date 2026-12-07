async page => {
  page.setDefaultTimeout(12000);
  const check=(x,m)=>{if(!x)throw Error(m)};
  const backup=await page.evaluate(()=>localStorage.getItem('todo-local-preview-v1'));
  const ids={button:crypto.randomUUID(),empty:crypto.randomUUID(),board:crypto.randomUUID(),delegate:crypto.randomUUID()};
  try {
    await page.evaluate(async ids=>{
      for(const [key,id] of Object.entries(ids))await supabaseClient.rpc('task_command',{action:'create',payload:{id,text:'Example '+key,category:'soft-services',period:'week',visibility:'shared'}});
      await syncFromRemote({force:true});state.view='all-week';state.preferences.ownerFilter='all';state.preferences.viewMode='list';render();
    },ids);
    let row=page.locator(`.task[data-task-id="${ids.button}"]`);
    await row.getByRole('button',{name:/Open details:/}).click();
    await row.getByRole('button',{name:'Delete task',exact:true}).click();
    await page.waitForFunction(id=>!state.tasks.some(t=>t.id===id),ids.button);
    check(await page.evaluate(id=>JSON.parse(localStorage.getItem('todo-local-preview-v1')).todos.find(t=>t.id===id).deleted_at,ids.button),'Delete was not persisted');
    row=page.locator(`.task[data-task-id="${ids.empty}"]`);
    await row.getByRole('textbox',{name:/Task name:/}).fill('');
    await row.getByRole('textbox',{name:/Task name:/}).press('Tab');
    await page.waitForFunction(id=>!state.tasks.some(t=>t.id===id),ids.empty);
    row=page.locator(`.task[data-task-id="${ids.delegate}"]`);
    await row.getByRole('button',{name:/Open details:/}).click();
    await row.getByRole('radiogroup',{name:'Assignee',exact:true}).getByRole('radio',{name:'EA',exact:true}).click();
    await page.waitForFunction(id=>state.tasks.find(t=>t.id===id).owner_id==='20000000-0000-0000-0000-000000000002',ids.delegate);
    check(await page.evaluate(id=>state.tasks.find(t=>t.id===id).period==='week',ids.delegate),'Delegation moved the weekly slot');
    row=page.locator(`.task[data-task-id="${ids.delegate}"]`);
    await row.getByRole('radiogroup',{name:'Assignee',exact:true}).getByRole('radio',{name:'Rebecca',exact:true}).click();
    await page.waitForFunction(id=>state.tasks.find(t=>t.id===id).owner_id==='20000000-0000-0000-0000-000000000001',ids.delegate);
    await page.evaluate(()=>{state.expandedTaskId=null;render()});
    await page.getByRole('button',{name:'Switch to board view',exact:true}).click();
    const card=page.locator(`.board-card[data-task-id="${ids.board}"]`);
    await card.scrollIntoViewIfNeeded();
    await card.getByRole('button',{name:/Open details:/}).click();
    await page.locator('.board-task-details').waitFor();
    await card.getByRole('button',{name:/Close details:/}).click();
    check(!await page.locator('.board-task-details').count(),'Board details did not close');
    await card.getByRole('textbox',{name:/Task name:/}).click();
    check(!await page.locator('.board-task-details').count(),'Editing opened board details');
    const source=await card.boundingBox(), target=await page.locator('.board-column[data-status="progress"]').boundingBox();
    await page.mouse.move(source.x+5,source.y+10);await page.mouse.down();await page.mouse.move(target.x+target.width/2,target.y+90,{steps:16});await page.mouse.up();
    await page.waitForTimeout(400);
    if(!await page.evaluate(id=>state.tasks.find(t=>t.id===id).status==='progress',ids.board))throw Error('Pointer drop failed: '+JSON.stringify(await page.evaluate(()=>({drag:state.pointerDrag,task:state.tasks.find(t=>t.text==='Example board')}))));
    await page.waitForFunction(id=>state.tasks.find(t=>t.id===id).status==='progress',ids.board);
    await page.evaluate(()=>flushRemoteTasks());
    check(await page.evaluate(id=>JSON.parse(localStorage.getItem('todo-local-preview-v1')).todos.find(t=>t.id===id).status==='progress',ids.board),'Board status did not persist');
    await page.reload();
    await page.locator(`.board-column[data-status="progress"] .board-card[data-task-id="${ids.board}"]`).waitFor();
    return 'PASS: button deletion, blank-title deletion, two-way assignment retaining week, pointer drag across columns, persisted after reload';
  } finally { await page.evaluate(backup=>{if(backup===null)localStorage.removeItem('todo-local-preview-v1');else localStorage.setItem('todo-local-preview-v1',backup)},backup);await page.reload(); }
}
