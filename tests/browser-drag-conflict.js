async (page) => {
  const check = (condition,message) => { if(!condition)throw new Error(message); };
  const first = page.getByRole('textbox',{name:'Todo',exact:true}).first();
  const second = page.getByRole('textbox',{name:'Todo',exact:true}).nth(1);
  const a = await first.boundingBox(), b = await second.boundingBox();
  await page.mouse.move(a.x+30,a.y+15); await page.mouse.down();
  await page.mouse.move(b.x+30,b.y+b.height-2,{steps:10}); await page.mouse.up();
  await page.waitForFunction(()=>state.tasks[0].text==='Prepare the travel itinerary');
  await page.getByRole('button',{name:'Switch to board view',exact:true}).click();
  await page.locator('.board-card').filter({hasText:'Prepare the travel itinerary'}).dragTo(page.locator('.board-column[data-status="progress"]'));
  await page.waitForFunction(()=>state.tasks.find(t=>t.text==='Prepare the travel itinerary').status==='progress');
  await page.getByRole('button',{name:'Open Prepare the travel itinerary',exact:true}).click();
  check(await page.locator('.board-task-details').count()===1,'Board task details unavailable');
  await page.getByRole('button',{name:'Close task details',exact:true}).click();
  await page.screenshot({path:'output/playwright/board-final.png'});
  await page.getByRole('button',{name:'Switch to list view',exact:true}).click();
  await page.evaluate(async()=>{
    await flushRemoteTasks();
    const task=__fixture.todos.find(t=>t.text==='Prepare the travel itinerary');
    task.notes='Colleague’s latest notes';task.updated_at=new Date(Date.now()+1000).toISOString();
    const original=supabaseClient.rpc;let first=true;
    supabaseClient.rpc=async(name,args)=>{
      if(first&&name==='task_command'&&args.action==='patch'){first=false;return {error:{code:'40001',message:'Conflict'}};}
      return original(name,args);
    };
  });
  await page.getByRole('textbox',{name:'Todo',exact:true}).first().fill('Prepare the updated travel itinerary');
  await page.getByRole('button',{name:'Review',exact:true}).waitFor();
  await page.getByRole('button',{name:'Review',exact:true}).click();
  await page.getByRole('button',{name:'Save',exact:true}).click();
  await page.waitForFunction(()=>state.tasks.some(t=>t.text==='Prepare the updated travel itinerary'&&t.notes==='Colleague’s latest notes'));
  return 'List drag, board drag, expanded board details and conflict resolution preserving colleague edits passed';
}
