/* A local sample-data adapter for viewing the implemented UI, never shipped in dist. */
(() => {
  const owner = '20000000-0000-0000-0000-000000000001';
  const assistant = '20000000-0000-0000-0000-000000000002';
  const workspace = '10000000-0000-0000-0000-000000000001';
  const key = 'todo-local-preview-v1';
  const actor = sessionStorage.getItem('todo-preview-actor') === assistant ? assistant : owner;
  const now = () => new Date().toISOString();
  const clone = value => structuredClone(value);
  function task(text, period, assigned = owner, status = 'todo') {
    return { id: crypto.randomUUID(), workspace_id: workspace, user_id: assigned, owner_id: assigned,
      text, period, status, category: 'soft-services', visibility: 'shared', approval: 'accepted',
      completed: status === 'complete', completed_at: null, created_at: now(), updated_at: now(),
      supporting_links: [], notes: '', due_date: null, discussion_url: null, sort_order: 0 };
  }
  function initial() {
    const categories = [
      ['soft-services','Soft Services','SS',false], ['personal','Personal','PS',false], ['cooking','Cooking','CK',false],
      ['idea-farm','Idea Farm','IF',true], ['sephora','Sephora','SP',true], ['offhours','Offhours','OH',true],
    ].map(([id,label,abbreviation,archived],sort_order)=>({id,label,abbreviation,archived,sort_order,workspace_id:workspace}));
    const todos = [task('Review the weekly priorities','week'),task('Prepare the travel itinerary','week',owner,'progress'),
      task('Confirm next week’s meetings','future',owner,'waiting'),task('Ideas for the spring launch','backlog',owner,'backlog'),
      task('Compare hotel options','week',assistant,'progress'),task('Follow up on the venue','future',assistant,'waiting')];
    todos.forEach((t,i)=>t.sort_order=i);
    return { workspaces:[{id:workspace,owner_id:owner,name:'Preview workspace',timezone:'America/New_York',created_at:now()}],
      workspace_members:[{workspace_id:workspace,user_id:owner,role:'owner',display_name:'Rebecca'},
        {workspace_id:workspace,user_id:assistant,role:'assistant',display_name:'Assistant'}],
      workspace_categories:categories,todos,preferences:[],task_proposals:[],task_activity:[],workspace_invitations:[],slack_connections:[] };
  }
  let db;
  try { db = JSON.parse(localStorage.getItem(key)) || initial(); } catch { db = initial(); }
  const persist = () => localStorage.setItem(key, JSON.stringify(db));
  const readable = t => t && !t.deleted_at && (t.visibility === 'shared' || t.owner_id === actor);
  const audit = (t,event,changes={}) => db.task_activity.push({id:crypto.randomUUID(),task_id:t.id,actor_id:actor,event,changes,created_at:now()});
  const user = {id:actor,email:actor === owner ? 'rebecca@preview.example' : 'assistant@preview.example'};
  function from(table) {
    const filters=[], orders=[]; let single=false, limit=Infinity;
    const query = { select:()=>query, eq:(k,v)=>{filters.push(r=>r[k]===v);return query;},
      is:(k,v)=>{filters.push(r=>(r[k]??null)===v);return query;},gt:(k,v)=>{filters.push(r=>r[k]>v);return query;},
      order:(k,{ascending=true}={})=>{orders.push([k,ascending]);return query;},
      limit:n=>{limit=n;return query;},maybeSingle:()=>{single=true;return query;},
      upsert:async row=>{const rows=db[table] ||= [];const index=rows.findIndex(r=>r.user_id===actor);if(index<0)rows.push(clone(row));else rows[index]=clone(row);persist();return {error:null};},
      then(resolve) {
        let rows = (db[table] || []).filter(r=>filters.every(f=>f(r)));
        if(table==='todos')rows=rows.filter(readable);
        if(['task_activity','task_proposals'].includes(table))rows=rows.filter(r=>readable(db.todos.find(t=>t.id===r.task_id)));
        if(table==='preferences')rows=rows.filter(r=>r.user_id===actor);
        rows.sort((a,b)=>{for(const [k,asc] of orders){const c=String(a[k]??'').localeCompare(String(b[k]??''),undefined,{numeric:true});if(c)return asc?c:-c;}return 0;});
        rows=rows.slice(0,limit);return Promise.resolve({data:clone(single?rows[0]??null:rows),error:null}).then(resolve);
      } };
    return query;
  }
  async function rpc(name, {action,payload:p={}}={}) {
    try {
      if(name==='rollover_workspace')return {data:null,error:null};
      if(name==='workspace_command') {
        if(actor!==owner)throw new Error('Workspace owner access required');
        if(action==='category'){const index=db.workspace_categories.findIndex(c=>c.id===p.id);const category={...p,workspace_id:workspace};if(index<0)db.workspace_categories.push(category);else db.workspace_categories[index]=category;}
        else if(action==='rename')db.workspace_members.find(m=>m.user_id===actor).display_name=p.display_name;
        else if(action==='timezone')db.workspaces[0].timezone=p.timezone;
        else throw new Error('Live account and Slack setup are unavailable in this sample-data preview.');
        persist();return {data:{},error:null};
      }
      if(name!=='task_command')throw new Error('This action needs the live workspace.');
      let t=db.todos.find(t=>t.id===p.id);
      if(action==='create') {
        t={...task(p.text,p.period,p.owner_id||actor),...clone(p),user_id:actor};
        if(t.visibility==='private'&&t.owner_id!==actor)throw new Error('Share a task before delegating');
        t.approval=actor!==owner&&t.owner_id!==actor&&t.period!=='backlog'?'pending':'accepted';
        if(t.period==='backlog')t.status='backlog';
        db.todos.push(t);audit(t,'Task created');
        if(t.approval==='pending')db.task_proposals.push({id:crypto.randomUUID(),task_id:t.id,proposed_by:actor,period:t.period,state:'pending'});
      } else {
        if(!readable(t))throw new Error('Task not found');
        if(p.expected_updated_at&&p.expected_updated_at!==t.updated_at)return {error:{code:'40001',message:'Task changed. Refresh and try again.'}};
        if(action==='patch') {
          if(t.approval!=='accepted')throw new Error('Review this proposal first');
          if('period' in p&&actor!==owner&&t.owner_id!==actor&&(p.period!==t.period||t.review_week)) {
            let proposal=db.task_proposals.find(r=>r.task_id===t.id&&r.state==='pending');
            if(proposal)Object.assign(proposal,{period:p.period,proposed_by:actor});else db.task_proposals.push({id:crypto.randomUUID(),task_id:t.id,proposed_by:actor,period:p.period,state:'pending'});
            audit(t,'Rescheduling proposed');persist();return {data:{task:clone(t),proposed:true},error:null};
          }
          if(p.owner_id&&p.owner_id!==t.owner_id){if(actor!==owner&&t.owner_id!==actor)throw new Error('Only the task owner or workspace owner can reassign this task');if(!db.workspace_members.some(m=>m.user_id===p.owner_id))throw new Error('Choose a workspace member');if(t.visibility==='private')throw new Error('Share this task before delegating');/* Preserve timing when reassigning. */}
          if(p.visibility&&t.owner_id!==actor)throw new Error('Only the task owner can change visibility');
          Object.assign(t,clone(p));
          if('period' in p)t.review_week=null;
          if(p.status){t.completed=p.status==='complete';t.completed_at=t.completed?now():null;if(!t.completed)t.archived_at=null;}
          audit(t,'Task updated');
        } else if(action==='archive') {
          if(!t.completed||t.approval!=='accepted')throw new Error('Complete the task before archiving');
          if(t.owner_id!==actor&&actor!==owner)throw new Error('Only the owner can archive this task');
          t.archived_at=t.archived_at||now();audit(t,'Task archived');
        } else if(action==='add_to_my_tasks') {
          if(t.approval!=='accepted'||t.completed)throw new Error('Choose an active, accepted task');
          if(t.owner_id!==actor&&actor!==owner)throw new Error('Ask the task owner to reassign this task');
          if(t.owner_id!==actor&&t.visibility!=='shared')throw new Error('Share a task before reassigning');
          if(t.attention_to&&t.attention_to!==actor&&t.attention_by!==actor)throw new Error('Only the recipient or requester can clear this request');
          const changes=Object.fromEntries(['attention_to','attention_by','attention_note'].map(k=>[k,{from:t[k],to:null}]));
          const hadRequest=!!t.attention_to;
          t.owner_id=actor;t.period='week';t.review_week=null;t.scheduled_week=new Date().toISOString().slice(0,10);
          t.attention_to=null;t.attention_by=null;t.attention_note=null;
          audit(t,hadRequest?'Attention resolved':'Ownership changed',changes);
        } else if(action==='attention') {
          if(t.visibility!=='shared')throw new Error('Share the task first');
          t.attention_to=p.attention_to;t.attention_by=actor;t.attention_note=p.attention_note;audit(t,'Attention requested');
        } else if(action==='resolve_attention'){
          if(t.attention_to!==actor&&t.attention_by!==actor)throw new Error('Only the recipient or requester can clear this request');
          const changes=Object.fromEntries(['attention_to','attention_by','attention_note'].map(k=>[k,{from:t[k],to:null}]));
          t.attention_to=null;t.attention_by=null;t.attention_note=null;audit(t,'Attention resolved',changes);
        }
        else if(action==='review') {
          if(t.owner_id!==actor&&actor!==owner)throw new Error('Only the owner can approve');
          const proposal=db.task_proposals.find(r=>r.task_id===t.id&&r.state==='pending');
          if(!proposal)throw new Error('No pending proposal');
          proposal.state=p.decision==='dismiss'?'dismissed':'accepted';
          if(p.decision==='dismiss'){if(t.approval==='pending')t.approval='dismissed';}
          else{t.approval='accepted';t.period=p.period||proposal.period;t.review_week=null;if(p.owner_id)t.owner_id=p.owner_id;}
          audit(t,'Proposal reviewed');
        } else if(action==='delete'){t.deleted_at=now();audit(t,'Task removed');}
        else throw new Error('This action needs the live workspace.');
      }
      t.updated_at=new Date(Math.max(Date.now(),new Date(t.updated_at).getTime()+1)).toISOString();
      persist();return {data:{task:clone(t)},error:null};
    } catch(error){return {error:{message:error.message}};}
  }
  globalThis.supabase={createClient:()=>({from,rpc,auth:{getSession:async()=>({data:{session:{user}}}),onAuthStateChange:()=>{},
    signOut:async()=>{sessionStorage.setItem('todo-preview-actor',actor===owner?assistant:owner);location.reload();return {}; }},
    functions:{invoke:async()=>({error:{message:'External services are disabled in this local preview.'}})}})};
  // Keep the preview self-contained and the reference corner yellow.
  globalThis.fetch=async resource=>{
    const url=String(resource);
    if(url.startsWith('https://geocoding-api.open-meteo.com/'))return new Response(JSON.stringify({results:[{latitude:40,longitude:-74}]}));
    if(url.startsWith('https://api.open-meteo.com/'))return new Response(JSON.stringify({current:{temperature_2m:52,weather_code:0,is_day:1}}));
    throw new Error('External requests are disabled in this local preview.');
  };
  document.addEventListener('DOMContentLoaded',()=>{
    const bar=document.createElement('aside');bar.setAttribute('aria-label','Local preview controls');
    bar.style.cssText='position:fixed;bottom:8px;left:50%;transform:translateX(-50%);z-index:150;display:flex;gap:14px;align-items:center;font:12px Arial;color:var(--muted-strong);background:var(--bg);padding:8px 12px;white-space:nowrap';
    const label=document.createElement('span');label.textContent='Local preview · Sample data';bar.append(label);
    for(const [text,action] of [[actor===owner?'View as EA':'View as Rebecca',()=>{sessionStorage.setItem('todo-preview-actor',actor===owner?assistant:owner);location.reload();}],['Reset',()=>{localStorage.removeItem(key);for(const id of [owner,assistant])localStorage.removeItem(`personal-todos-preferences-v1:${id}`);location.reload();}]]) {
      const button=document.createElement('button');button.type='button';button.textContent=text;button.className='quiet-button';button.addEventListener('click',action);bar.append(button);
    }
    document.body.append(bar);
  });
})();
