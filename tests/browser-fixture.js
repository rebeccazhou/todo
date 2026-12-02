async (page) => {
  await page.route('https://cdn.jsdelivr.net/**', route => route.fulfill({ contentType: 'application/javascript', body: `
    (() => {
      const uid = '20000000-0000-0000-0000-000000000001', ea = '20000000-0000-0000-0000-000000000002', wid = '10000000-0000-0000-0000-000000000001';
      const stamp = new Date().toISOString();
      const task = (id,text,period) => ({id,workspace_id:wid,user_id:uid,owner_id:uid,text,period,category:'soft-services',status:'todo',visibility:'shared',approval:'accepted',completed:false,created_at:stamp,updated_at:stamp,sort_order:0,supporting_links:[],notes:''});
      const tables = {
        workspaces:[{id:wid,owner_id:uid,timezone:'America/New_York',created_at:stamp}],
        workspace_members:[{workspace_id:wid,user_id:uid,role:'owner',display_name:'Rebecca'},{workspace_id:wid,user_id:ea,role:'assistant',display_name:'Assistant'}],
        workspace_categories:[{id:'soft-services',label:'Soft Services',abbreviation:'SS',archived:false},{id:'idea-farm',label:'Idea Farm',archived:true},{id:'sephora',label:'Sephora',archived:true},{id:'offhours',label:'Offhours',archived:true},{id:'personal',label:'Personal',abbreviation:'PS',archived:false},{id:'cooking',label:'Cooking',abbreviation:'CK',archived:false}],
        todos:[task('30000000-0000-0000-0000-000000000001','Review the weekly priorities','week'),task('30000000-0000-0000-0000-000000000002','Prepare the travel itinerary','week'),task('30000000-0000-0000-0000-000000000003','Confirm next week’s meetings','future')],
        preferences:null,task_proposals:[],task_activity:[],workspace_invitations:[]
      };
      tables.todos.forEach((t,i)=>t.sort_order=i); tables.workspace_categories.forEach(c=>c.workspace_id=wid);
      window.__fixture = tables;
      window.supabase = {createClient:()=>({
        auth:{ getSession:async()=>({data:{session:{user:{id:uid,email:'test@example.com'}}}}),onAuthStateChange:()=>{},signOut:async()=>({}) },
        from:(table)=>{ const filters=[]; let single=false; const q={select:()=>q,order:()=>q,eq:(k,v)=>{filters.push(t=>t[k]===v);return q},is:(k,v)=>{filters.push(t=>t[k]===v);return q},gt:()=>q,limit:()=>q,maybeSingle:()=>{single=true;return q},upsert:async p=>{tables[table]=p;return {error:null}},then:(resolve)=>{let data=tables[table];if(Array.isArray(data)){data=data.filter(t=>filters.every(f=>f(t)));if(single)data=data[0]||null;}return Promise.resolve({data,error:null}).then(resolve)}};return q},
        rpc:async(name,{w,action,payload:p={}})=>{if(name==='rollover_workspace')return {data:null};if(name==='workspace_command')return {data:{}};
          let t=tables.todos.find(t=>t.id===p.id);
          if(action==='create'){t={...task(p.id,p.text,p.period),...p};tables.todos.push(t)}
          else if(action==='delete'){tables.todos=tables.todos.filter(t=>t.id!==p.id)}
          else {Object.assign(t,p);if(p.status){t.completed=p.status==='complete';t.completed_at=t.completed?new Date().toISOString():null}}
          t.updated_at=new Date().toISOString();return {data:{task:{...t}},error:null};
        }, functions:{invoke:async()=>({error:{message:'Slack is not configured in browser fixtures'}})}
      })};
    })();` }));
  await page.route('https://geocoding-api.open-meteo.com/**', route => route.fulfill({ json: { results: [{ latitude:40,longitude:-74 }] } }));
  await page.route('https://api.open-meteo.com/**', route => route.fulfill({ json: { current:{temperature_2m:52,weather_code:0,is_day:1} } }));
  await page.evaluate(() => localStorage.removeItem('personal-todos-preferences-v1:20000000-0000-0000-0000-000000000001'));
  await page.reload();
  await page.getByRole('button',{name:'Show Mine tasks'}).waitFor();
  await page.screenshot({path:'output/playwright/after.png'});
  return 'Workspace fixture loaded';
}
