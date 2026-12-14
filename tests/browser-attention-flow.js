async page => {
  page.setDefaultTimeout(12000);
  const check=(condition,message)=>{if(!condition)throw Error(message)};
  const backup=await page.evaluate(()=>localStorage.getItem('todo-local-preview-v1'));
  const ids={keep:crypto.randomUUID(),take:crypto.randomUUID(),ask:crypto.randomUUID()};
  try{
    await page.evaluate(async ids=>{
      for(const [kind,id] of Object.entries(ids))await supabaseClient.rpc('task_command',{action:'create',payload:{id,text:'Example '+kind+' request',category:'soft-services',period:'week',visibility:'shared'}});
      const db=JSON.parse(localStorage.getItem('todo-local-preview-v1'));
      for(const kind of ['keep','take'])Object.assign(db.todos.find(t=>t.id===ids[kind]),{owner_id:'20000000-0000-0000-0000-000000000002',attention_by:'20000000-0000-0000-0000-000000000002',attention_to:'20000000-0000-0000-0000-000000000001',attention_note:kind==='keep'?'Which option should I use?':'Please take responsibility for the brief',review_week:'2026-12-14',notes:'Keep the original brief context',due_date:'2026-12-18',status:'waiting'});
      localStorage.setItem('todo-local-preview-v1',JSON.stringify(db));
    },ids);
    await page.reload();await page.evaluate(()=>{state.view='all-week';state.preferences.ownerFilter='mine';state.preferences.viewMode='list';render()});
    const task=id=>page.locator(`.task[data-task-id="${id}"]`);
    check(await task(ids.keep).locator('.attention-question').isVisible(),'Question requires opening details');
    check(await task(ids.keep).count()===1,'Active request is duplicated');
    await page.screenshot({path:'output/playwright/attention-requests-desktop.png'});
    await page.setViewportSize({width:390,height:844});check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Mobile attention UI overflows');await page.screenshot({path:'output/playwright/attention-requests-mobile.png'});await page.setViewportSize({width:1280,height:900});
    await task(ids.keep).getByRole('button',{name:'Clear input request and keep task assignment',exact:true}).click();
    let saved=await page.evaluate(id=>state.tasks.find(t=>t.id===id),ids.keep);
    check(saved.owner_id.endsWith('0002')&&saved.review_week==='2026-12-14'&&!saved.attention_to,'Clear changed ownership or scheduling');
    await page.getByRole('button',{name:'View task',exact:true}).click();
    await task(ids.keep).locator('.task-details').waitFor();
    check(await task(ids.keep).locator('..').getAttribute('class')!==null,'Resolved task is inaccessible');
    await page.getByRole('button',{name:'Show Mine tasks',exact:true}).click();
    await page.locator('.attention-history summary').click();
    const history=page.locator(`.resolved-attention-item[data-task-id="${ids.keep}"]`);
    check((await history.innerText()).includes('Monday Review'),'History omits task location');
    check((await history.innerText()).includes('Which option should I use?'),'History lost request context');
    await history.getByRole('button',{name:'Add resolved task to my This Week',exact:true}).click();
    saved=await page.evaluate(id=>state.tasks.find(t=>t.id===id),ids.keep);
    check(saved.owner_id.endsWith('0001')&&saved.period==='week'&&!saved.review_week&&saved.notes==='Keep the original brief context','Resolved task did not become mine this week');
    await task(ids.take).getByRole('button',{name:'Add attention task to my This Week',exact:true}).click();
    saved=await page.evaluate(id=>state.tasks.find(t=>t.id===id),ids.take);
    check(saved.owner_id.endsWith('0001')&&saved.period==='week'&&!saved.attention_to&&!saved.review_week&&saved.status==='waiting'&&saved.due_date==='2026-12-18','Taking request lost details or left flags');
    const ask=task(ids.ask);await ask.getByRole('button',{name:/Open details:/}).click();
    await ask.getByRole('button',{name:'Request task input',exact:true}).click();
    await page.getByRole('dialog').getByRole('heading',{name:'Ask Assistant',exact:true}).waitFor();
    await page.getByRole('dialog').getByRole('textbox',{name:'Question',exact:true}).fill('Can you confirm the venue?');
    await page.getByRole('button',{name:'Request input',exact:true}).click();
    await page.getByRole('dialog').waitFor({state:'detached'});
    saved=await page.evaluate(id=>state.tasks.find(t=>t.id===id),ids.ask);
    check(saved.attention_to.endsWith('0002')&&saved.owner_id.endsWith('0001'),'Request input changed assignee');
    await ask.getByRole('button',{name:'Clear input request and keep task assignment',exact:true}).click();
    await page.reload();await page.getByRole('button',{name:'Show Mine tasks',exact:true}).click();
    await task(ids.keep).waitFor();await task(ids.take).waitFor();
    return 'PASS: visible request, clear without assignment, destination link, recoverable history, atomic take into Mine/This Week, direct question form, reload persistence, and mobile layout';
  }finally{await page.evaluate(backup=>{if(backup===null)localStorage.removeItem('todo-local-preview-v1');else localStorage.setItem('todo-local-preview-v1',backup)},backup);await page.reload()}
}
