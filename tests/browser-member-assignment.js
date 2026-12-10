async page => {
  page.setDefaultTimeout(12000);
  const check=(condition,message)=>{if(!condition)throw Error(message)};
  const backup=await page.evaluate(()=>({db:localStorage.getItem('todo-local-preview-v1'),actor:sessionStorage.getItem('todo-preview-actor')}));
  const id=crypto.randomUUID();
  try{
    await page.getByRole('button',{name:'View as EA',exact:true}).click();
    await page.getByRole('button',{name:'View as Rebecca',exact:true}).waitFor();
    await page.evaluate(async id=>{
      const {error}=await supabaseClient.rpc('task_command',{action:'create',payload:{id,text:'Example kickoff handoff',category:'soft-services',period:'future',visibility:'shared',notes:'Example handoff context',supporting_links:[{label:'Example brief',url:'https://example.invalid/brief'}]}});if(error)throw Error(error.message);
      const {error:patchError}=await supabaseClient.rpc('task_command',{action:'patch',payload:{id,due_date:'2026-12-18',status:'progress'}});if(patchError)throw Error(patchError.message);
      await syncFromRemote({force:true});state.view='all-week';state.preferences.ownerFilter='mine';state.preferences.viewMode='list';render();
    },id);
    const row=page.locator(`.task[data-task-id="${id}"]`);await row.getByRole('button',{name:/Open details:/}).click();
    const assign=row.getByRole('radiogroup',{name:'Assignee',exact:true}).getByRole('radio',{name:'Rebecca',exact:true});check(await assign.isEnabled(),'Assistant cannot choose Rebecca');await assign.click();
    await page.waitForFunction(id=>state.tasks.find(t=>t.id===id)?.owner_id==='20000000-0000-0000-0000-000000000001',id);
    check(!await row.count(),'Handed-off task stayed in Mine');
    await page.getByRole('button',{name:'Show Rebecca tasks',exact:true}).click();
    await row.getByRole('button',{name:/Close details:|Open details:/}).waitFor();
    const task=await page.evaluate(id=>state.tasks.find(t=>t.id===id),id);
    check(task.period==='future'&&task.status==='progress'&&task.due_date==='2026-12-18'&&task.notes==='Example handoff context'&&task.supporting_links[0].url==='https://example.invalid/brief','Handoff changed timing or details');
    if(!await row.getByRole('radiogroup',{name:'Assignee',exact:true}).count())await row.getByRole('button',{name:/Open details:/}).click();
    check(await row.getByRole('radiogroup',{name:'Assignee',exact:true}).getAttribute('aria-disabled')==='true','Assistant can reassign another person’s task');
    await page.reload();await page.getByRole('button',{name:'Show Rebecca tasks',exact:true}).click();await row.waitFor();
    await page.getByRole('button',{name:'View as Rebecca',exact:true}).click();await page.getByRole('button',{name:'View as EA',exact:true}).waitFor();
    await page.getByRole('button',{name:'Show Mine tasks',exact:true}).click();await row.waitFor();
    return 'PASS: assistant can assign her shared task to Rebecca; Mine updates, timing and details persist after reload, Rebecca sees it, and unrelated assignment stays locked';
  }finally{
    await page.evaluate(backup=>{for(const [storage,key,value] of [[localStorage,'todo-local-preview-v1',backup.db],[sessionStorage,'todo-preview-actor',backup.actor]]){if(value===null)storage.removeItem(key);else storage.setItem(key,value)}},backup);await page.reload();
  }
}
