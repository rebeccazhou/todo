async page => {
 await page.goto('http://127.0.0.1:1421/');await page.getByRole('button',{name:'Show Mine tasks',exact:true}).waitFor();
 const key='granola-suggestions-v1:20000000-0000-0000-0000-000000000001';
 const backup=await page.evaluate(key=>({db:localStorage.getItem('todo-local-preview-v1'),inbox:localStorage.getItem(key)}),key);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try {
  const taskId=await page.locator('.task').filter({has:page.getByRole('textbox',{name:'Task name: Review the weekly priorities',exact:true})}).getAttribute('data-task-id');
  const first=page.locator(`.task[data-task-id="${taskId}"]`);
  const title=first.locator('textarea.task-title');
  await title.click();await title.fill('Review the weekly priorities carefully');
  if(await page.locator('.task-details').count())throw Error('Text editing opened details');
  await page.keyboard.press('Home');await page.keyboard.press('Shift+End');
  if(!await title.evaluate(n=>n.selectionEnd>n.selectionStart))throw Error('Text cannot be selected');
  if(await page.evaluate(()=>Boolean(state.pointerDrag?.active)))throw Error('Selection became a drag');
  await page.keyboard.press('End');await page.keyboard.press('Enter');
  await page.waitForFunction(()=>[...state.snapshot.values()].some(t=>t.text==='Review the weekly priorities carefully'));
  await first.locator('.task-details-toggle').click();await first.locator('.task-details').waitFor();
  await first.locator('.task-details-toggle').click();if(await page.locator('.task-details').count())throw Error('Right-hand space did not close details');
  await page.reload();await page.getByRole('textbox',{name:'Task name: Review the weekly priorities carefully',exact:true}).waitFor();
  await page.getByRole('button',{name:'Show All tasks',exact:true}).click();
  await page.getByRole('textbox',{name:'Task name: Review the weekly priorities carefully',exact:true}).click();
  if(await page.locator('.task-details').count())throw Error('Owner initials interfered with editing');
  await page.getByRole('button',{name:'Switch to board view',exact:true}).click();
  const card=page.locator('.board-card').filter({has:page.getByRole('textbox',{name:'Task name: Review the weekly priorities carefully',exact:true})});
  await card.locator('textarea').fill('Review weekly priorities in board');await page.keyboard.press('Enter');
  await card.locator('.task-details-toggle').click();await page.locator('.board-task-details').waitFor();
  await page.getByRole('button',{name:'Switch to list view',exact:true}).click();
  await page.evaluate(key=>localStorage.setItem(key,JSON.stringify([
   {id:'review-next-1',text:'Send the partner a follow-up',details:'Thank them and ask for product feedback.',ownership:'unspecified',status:'pending',seen:true,category:'soft-services',period:'week',meetingTitle:'Example meeting',sourceUrl:'https://notes.granola.ai/d/example'},
   {id:'review-next-2',text:'Send the advisor a recap',details:'Include the current plan and helpful material.',ownership:'unspecified',status:'pending',seen:true,category:'soft-services',period:'week',meetingTitle:'Example meeting',sourceUrl:'https://notes.granola.ai/d/example'}
  ])),key);
  await page.reload();await page.getByRole('button',{name:'Granola, 2 to review',exact:true}).click();
  const suggestion=page.locator('.suggestion-card').first();await suggestion.getByRole('textbox',{name:'Action details',exact:true}).waitFor();
  await suggestion.getByRole('radio',{name:'Private',exact:true}).click();
  await page.setViewportSize({width:1440,height:1000});await page.screenshot({path:'output/playwright/granola-next-steps-desktop.png'});
  await suggestion.getByRole('button',{name:'Accept as mine',exact:true}).click();
  await page.waitForFunction(()=>state.tasks.some(t=>t.text==='Send the partner a follow-up'&&t.notes==='Thank them and ask for product feedback.'&&t.visibility==='private'));
  await page.getByRole('button',{name:/Soft Services/}).first().click();
  await page.setViewportSize({width:390,height:844});
  if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('Mobile overflow');
  await page.screenshot({path:'output/playwright/task-editing-mobile.png'});
  if(errors.length)throw Error(errors.join('; '));
  return 'PASS: direct edit and selection, Enter/save/reload, right-space toggle, owner view, board editing, unassigned review and preserved notes, mobile layout.';
 } finally {
  await page.evaluate(({backup,key})=>{for(const[k,v]of[[key,backup.inbox],['todo-local-preview-v1',backup.db]]){if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v);}}, {backup,key});await page.reload();
 }
}
