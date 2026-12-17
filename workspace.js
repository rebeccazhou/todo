/* Workspace behavior extends the original list without replacing its layout. */
const TASK_FIELDS = ['text', 'category', 'period', 'owner_id', 'status', 'visibility', 'due_date', 'notes', 'supporting_links', 'discussion_url', 'sort_order'];
let saving = null;
let saveRequested = false;
let taskMutationVersion = 0;
let toastTimer;
let sessionGeneration = 0;
let closeStatusPicker = null;
let unreadRequest = null;
let unreadCheckedAt = 0;

function updateSlackUnreadIndicator(title, task) {
  title = title.closest('.task-title-row') || title;
  title.querySelector('.slack-unread')?.remove();
  if (!('slackBaseDescription' in title.dataset)) title.dataset.slackBaseDescription = title.getAttribute('aria-description') || '';
  title.setAttribute('aria-description', title.dataset.slackBaseDescription);
  if (task.visibility !== 'shared' || task.approval !== 'accepted' || !task.discussion_url || state.slackUnread.get(task.id)?.url !== task.discussion_url || state.slackUnread.get(task.id)?.unread !== true) return;
  const indicator = el('span', 'slack-unread', '•');
  indicator.setAttribute('aria-label', 'Unread Slack thread messages');
  title.setAttribute('aria-description', `${title.dataset.slackBaseDescription} Unread Slack thread messages.`.trim());
  const toggle = title.querySelector('.task-details-toggle');
  if (toggle) title.insertBefore(indicator, toggle); else title.append(indicator);
}
async function refreshSlackUnread(focused = false) {
  if (!state.user || !state.workspace || document.hidden || unreadRequest) return;
  const tasks = state.tasks.filter(task => task.discussion_url && task.visibility === 'shared' && task.approval === 'accepted');
  if (!tasks.length) { state.slackUnread.clear(); return; }
  if (Date.now() - unreadCheckedAt < Math.max(focused ? 10000 : 60000, tasks.length * 1500)) return;
  unreadCheckedAt = Date.now();
  const generation = sessionGeneration;
  const workspaceId = state.workspace.id;
  unreadRequest = (async () => {
    const next = new Map();
    for (let offset = 0; offset < tasks.length; offset += 20) {
      const batch = tasks.slice(offset, offset + 20);
      const { data, error } = await supabaseClient.functions.invoke('slack-todo', { body: { action: 'unread_threads', workspace_id: workspaceId, task_ids: batch.map(task => task.id) } });
      if (generation !== sessionGeneration || state.workspace?.id !== workspaceId) return;
      if (error || !data?.enabled) break;
      for (const task of batch) next.set(task.id, { url: task.discussion_url, unread: data.unread?.[task.id] === true });
    }
    if (generation !== sessionGeneration || state.workspace?.id !== workspaceId) return;
    state.slackUnread = next;
    // Update only the inline indicator; preserve open editors and keyboard focus.
    for (const row of elements.content.querySelectorAll('.task[data-task-id], .board-card[data-task-id]')) {
      const task = state.tasks.find(task => task.id === row.dataset.taskId);
      const title = row.querySelector('.task-name') || row.querySelector(':scope > button');
      if (task && title) updateSlackUnreadIndicator(title, task);
    }
  })().catch(() => {
    if (generation !== sessionGeneration || state.workspace?.id !== workspaceId) return;
    state.slackUnread.clear();
    for (const indicator of elements.content.querySelectorAll('.slack-unread')) {
      const title = indicator.parentElement;
      title.setAttribute('aria-description', title.dataset.slackBaseDescription || '');
      indicator.remove();
    }
  }).finally(() => { unreadRequest = null; });
  await unreadRequest;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
function button(text, label, action, className = 'quiet-button') {
  const node = el('button', className, text);
  node.type = 'button';
  node.setAttribute('aria-label', label);
  node.title = label;
  node.addEventListener('click', action);
  return node;
}
function isWorkspaceOwner() { return state.members.some(m => m.user_id === state.user?.id && m.role === 'owner'); }
function memberName(id) { return state.members.find(m => m.user_id === id)?.display_name || 'Former member'; }
function selectedOwner() {
  return state.preferences.ownerFilter && !['mine', 'all'].includes(state.preferences.ownerFilter)
    ? state.preferences.ownerFilter : state.user?.id;
}
function matchesOwner(task) {
  return state.preferences.ownerFilter === 'all' || task.owner_id === selectedOwner();
}
function sortTasks(tasks) { return TodoWorkflow.sort(tasks, state.preferences.sortBy, state.preferences.sortDesc); }
function taskFromDatabase(row) {
  return normalizeTask({ ...row, completedAt: row.completed_at, createdAt: row.created_at, sortOrder: row.sort_order });
}
function taskPayload(task) {
  return Object.fromEntries(TASK_FIELDS.map(k => [k, k === 'sort_order' ? task.sortOrder : task[k] ?? null]));
}
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function saveTasks() {
  // Manual order is persisted independently of the chosen display sort.
  state.tasks.forEach((task, index) => { task.sortOrder = index; });
  saveRequested = true;
  queueRemoteSave();
}
function queueRemoteSave() {
  clearTimeout(state.syncTimer);
  state.syncTimer = setTimeout(() => { state.syncTimer = null; flushRemoteTasks(); }, 350);
}
async function rpc(name, args) {
  // An older read must not restore a row after a command changes or removes it.
  if (name === 'task_command') taskMutationVersion++;
  const { data, error } = await supabaseClient.rpc(name, args);
  if (name === 'task_command') taskMutationVersion++;
  if (error) throw error;
  return data;
}
async function forgetMissingTask(id, error, canForget = () => true) {
  if (error.message !== 'Task not found') return false;
  const generation = sessionGeneration;
  const { data, error: readError } = await supabaseClient.from('todos').select('id').eq('id', id).maybeSingle();
  if (generation !== sessionGeneration || readError || data || !canForget()) return false;
  state.snapshot.delete(id);
  state.tasks = state.tasks.filter(task => task.id !== id);
  if (state.expandedTaskId === id) state.expandedTaskId = null;
  return true;
}
async function flushRemoteTasks() {
  if (!state.workspace || !state.user) return;
  if (saving) { saveRequested = true; return saving; }
  clearTimeout(state.syncTimer);
  state.syncTimer = null;
  const generation = sessionGeneration;
  saving = (async () => {
    let editingTask;
    try {
      do {
        saveRequested = false;
        const tasks = state.tasks.map(t => ({ ...t }));
        const ids = new Set(tasks.map(t => t.id));
        for (const captured of tasks) {
          editingTask = captured;
          if (generation !== sessionGeneration) return;
          const previous = state.snapshot.get(captured.id);
          const fields = taskPayload(captured);
          const patch = previous ? Object.fromEntries(Object.entries(fields).filter(([k, v]) => !same(v, taskPayload(previous)[k]))) : fields;
          if (previous && Object.keys(patch).length === 0) continue;
          // Pending proposals cannot be edited. Incidental list ordering isn't an edit.
          if (previous && previous.approval !== 'accepted' && Object.keys(patch).length === 1 && 'sort_order' in patch) {
            const current = state.tasks.find(task => task.id === captured.id);
            if (current) current.sortOrder = previous.sortOrder;
            continue;
          }
          const action = previous ? 'patch' : 'create';
          if (!previous) {
            // Creation accepts the minimal fields; optional details follow in later patches.
            for (const k of ['status', 'due_date', 'discussion_url']) delete patch[k];
          }
          let result;
          try {
            result = await rpc('task_command', { w: state.workspace.id, action, payload: { id: captured.id, ...patch,
              ...(previous ? { expected_updated_at: previous.updated_at } : {}) } });
          } catch (error) {
            // Sorting touches every row. A stale, removed row must not block new tasks.
            // Never discard substantive edits made since this save began.
            const onlyOrderChanged = () => {
              const current = state.tasks.find(task => task.id === captured.id);
              return previous && current && TASK_FIELDS.every(key => key === 'sort_order' || same(taskPayload(current)[key], taskPayload(previous)[key]));
            };
            if (generation === sessionGeneration && onlyOrderChanged() && await forgetMissingTask(captured.id, error, onlyOrderChanged)) continue;
            throw error;
          }
          if (generation !== sessionGeneration) return;
          const canonical = taskFromDatabase(result.task);
          const current = state.tasks.find(t => t.id === captured.id);
          if (current) {
            for (const k of Object.keys(canonical)) {
              if (action === 'create' && [...TASK_FIELDS, 'sortOrder', 'completed', 'completedAt', 'review_week'].includes(k)) continue;
              if (same(current[k], captured[k]) || ['updated_at', 'approval', 'scheduled_week'].includes(k)) current[k] = canonical[k];
            }
          }
          state.snapshot.set(captured.id, canonical);
          if (action === 'create' && current && !same(taskPayload(current), taskPayload(canonical))) saveRequested = true;
          if (canonical.approval === 'pending' && !state.proposals.some(p => p.task_id === canonical.id)) state.proposals.push({ task_id: canonical.id, proposed_by: canonical.user_id, period: canonical.period });
          if (result.proposed) showToast('Rescheduling sent for approval');
        }
        for (const [id, previous] of [...state.snapshot]) {
          if (generation !== sessionGeneration) return;
          if (!ids.has(id)) {
            try {
              await rpc('task_command', { w: state.workspace.id, action: 'delete', payload: { id, expected_updated_at: previous.updated_at } });
            } catch (error) {
              if (generation !== sessionGeneration || !await forgetMissingTask(id, error)) throw error;
            }
            state.snapshot.delete(id);
          }
        }
      } while (saveRequested);
    } catch (error) {
      if (generation !== sessionGeneration) return;
      saveRequested = true;
      if (error.code === '40001' && editingTask) showToast('Task changed on another device. Your edits are unsaved.', 'Review', () => resolveTaskConflict(editingTask.id));
      else showToast(error.message || 'Could not save changes', 'Retry', async () => { await flushRemoteTasks(); await syncFromRemote(); });
      throw error;
    }
  })();
  try { await saving; } catch { /* Keep unsaved edits visible; the retry action is explicit. */ }
  finally { saving = null; }
}
async function resolveTaskConflict(id) {
  const { data, error } = await supabaseClient.from('todos').select('*').eq('id', id).maybeSingle();
  if (error || !data) { showToast('Task access changed. Reload the app to refresh your workspace.'); return; }
  const latest = taskFromDatabase(data);
  const current = state.tasks.find(t => t.id === id);
  const previous = state.snapshot.get(id);
  const mine = taskPayload(current), old = taskPayload(previous), remote = taskPayload(latest);
  const changed = TASK_FIELDS.filter(k => !same(mine[k], old[k]));
  formDialog('Review conflicting changes', form => {
    form.append(el('p', 'detail-hint', 'Choose which value to keep for each field you edited. Other changes from your colleague are preserved.'));
    return changed.map(key => {
      const choice = selectInput([['latest', 'Keep latest'], ['mine', 'Use my edit']], same(remote[key], old[key]) ? 'mine' : 'latest', () => {});
      form.append(field(key.replaceAll('_', ' '), choice), el('p', 'detail-hint', `Latest: ${JSON.stringify(remote[key])} · Yours: ${JSON.stringify(mine[key])}`));
      return { key, choice };
    });
  }, async choices => {
    Object.assign(current, latest);
    for (const { key, choice } of choices) if (choice.value === 'mine') {
      if (key === 'sort_order') current.sortOrder = mine[key]; else current[key] = mine[key];
    }
    current.completed = current.status === 'complete';
    state.snapshot.set(id, latest); saveRequested = true;
    await flushRemoteTasks(); if (saveRequested) return false;
    await syncFromRemote({ force: true });
  });
}
async function runTaskCommand(task, action, payload = {}) {
  if (!task || !state.workspace) return;
  await flushRemoteTasks();
  if (saveRequested) { showToast('Save your pending changes before continuing'); return; }
  const current = state.tasks.find(t => t.id === task.id);
  if (!current) return;
  try {
    const result = await rpc('task_command', { w: state.workspace.id, action,
      payload: { id: task.id, expected_updated_at: current.updated_at, ...payload } });
    if (result.task?.deleted_at) {
      state.tasks = state.tasks.filter(item => item.id !== task.id);
      state.snapshot.delete(task.id);
      if (state.expandedTaskId === task.id) state.expandedTaskId = null;
      render();
    }
    if (result.proposed) showToast('Rescheduling sent for approval');
    await syncFromRemote({ force: true });
    return result;
  } catch (error) {
    if (action === 'delete' && await forgetMissingTask(task.id, error)) { render(); return { deleted: true }; }
    showToast(error.message, 'Refresh', () => syncFromRemote());
  }
}
function preferencesFromDatabase(row) {
  return normalizePreferences({ ...row, viewMode: row.view_mode, ownerFilter: row.owner_filter, sortBy: row.sort_by, sortDesc: row.sort_desc });
}
function savePreferences() {
  if (!state.user) return;
  localStorage.setItem(`${PREF_STORAGE_KEY}:${state.user.id}`, JSON.stringify(state.preferences));
  saveRemotePreferences();
}
async function saveRemotePreferences() {
  if (!state.user) return;
  const p = state.preferences;
  const { error } = await supabaseClient.from('preferences').upsert({ user_id: state.user.id, collapsed: p.collapsed,
    theme: p.theme, zip: p.zip, view_mode: p.viewMode, owner_filter: p.ownerFilter, sort_by: p.sortBy, sort_desc: p.sortDesc });
  if (error) showToast('Could not save view preferences');
}
async function syncFromRemote({ force = false } = {}) {
  if (!state.user || state.isSyncing || saving) return;
  if (state.syncTimer || saveRequested) { await flushRemoteTasks(); if (saveRequested) return; }
  state.isSyncing = true;
  const generation = sessionGeneration;
  const mutationVersion = taskMutationVersion;
  let readBecameStale = false;
  try {
    const { data: workspaces, error } = await supabaseClient.from('workspaces').select('*').order('created_at');
    if (error) throw error;
    if (generation !== sessionGeneration) return;
    const workspace = workspaces.find(w => w.id === state.workspace?.id) || workspaces[0];
    if (!workspace) {
      state.workspace = null; state.tasks = []; state.members = []; state.proposals = []; state.attentionHistory = []; state.snapshot.clear();
      document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
      elements.content.replaceChildren(); elements.viewTabs.replaceChildren(); state.expandedTaskId = null;
      document.body.classList.add('auth-pending');
      elements.authMessage.textContent = 'No workspace access. Ask the workspace owner for an invitation, or create your own workspace.';
      document.querySelector('#createWorkspace').hidden = false;
      return;
    }
    state.workspace = workspace;
    await rpc('rollover_workspace', { w: workspace.id });
    const queries = [
      supabaseClient.from('todos').select('*').eq('workspace_id', workspace.id).order('sort_order').order('created_at'),
      supabaseClient.from('workspace_members').select('*').eq('workspace_id', workspace.id),
      supabaseClient.from('workspace_categories').select('*').eq('workspace_id', workspace.id).order('sort_order'),
      supabaseClient.from('task_proposals').select('*').eq('state', 'pending'),
      supabaseClient.from('slack_connections').select('channel_id,notifications').eq('workspace_id', workspace.id).maybeSingle(),
      supabaseClient.from('task_activity').select('task_id,created_at,changes').eq('event', 'Attention resolved').eq('actor_id', state.user.id).order('created_at', { ascending: false }).limit(30),
    ];
    if (!state.preferencesLoaded) queries.push(supabaseClient.from('preferences').select('*').eq('user_id', state.user.id).maybeSingle());
    const results = await Promise.all(queries);
    for (const result of results) if (result.error) throw result.error;
    if (generation !== sessionGeneration) return;
    if (mutationVersion !== taskMutationVersion) { readBecameStale = true; return; }
    // Don't replace text while someone is entering it. The next focus/poll catches up.
    if (!force && ['TEXTAREA', 'INPUT', 'SELECT'].includes(document.activeElement?.tagName) && !document.body.classList.contains('auth-pending')) return;
    const [tasks, members, categories, proposals, slackConnection, attentionHistory, preferences] = results.map(r => r.data);
    state.tasks = tasks.map(taskFromDatabase);
    state.snapshot = new Map(state.tasks.map(t => [t.id, { ...t }]));
    state.members = members;
    state.categories = categories;
    state.proposals = proposals; state.attentionHistory = attentionHistory || [];
    state.slackChannelId = slackConnection?.channel_id;
    state.slackAutoPost = Boolean(slackConnection?.notifications);
    if (!state.preferencesLoaded) {
      state.preferences = preferences ? preferencesFromDatabase(preferences) : normalizePreferences(null);
      state.preferencesLoaded = true;
      const cache = localStorage.getItem(`${PREF_STORAGE_KEY}:${state.user.id}`);
      if (!preferences && cache) state.preferences = normalizePreferences(JSON.parse(cache));
    }
    if (state.preferences.ownerFilter !== 'all' && state.preferences.ownerFilter !== 'mine' && !state.members.some(m => m.user_id === state.preferences.ownerFilter)) state.preferences.ownerFilter = 'mine';
    if (!['all-week', 'granola'].includes(state.view) && !state.categories.some(c => c.id === state.view && !c.archived)) state.view = state.categories.find(c => !c.archived)?.id || 'all-week';
    document.body.classList.remove('auth-pending');
    render();
    openLinkedTask();
  } catch (error) {
    if (generation !== sessionGeneration) return;
    const message = /workspaces|does not exist|schema cache/.test(error.message) ? 'The workspace database update must be installed before this app can open.' : error.message;
    if (document.body.classList.contains('auth-pending')) elements.authMessage.textContent = message;
    else showToast(message);
  } finally {
    if (generation === sessionGeneration) {
      state.isSyncing = false;
      if (readBecameStale) void syncFromRemote();
    }
  }
}
function showToast(message, actionLabel, action) {
  let toast = document.querySelector('#workspaceToast');
  if (!toast) { toast = el('div', 'workspace-toast'); toast.id = 'workspaceToast'; toast.setAttribute('role', 'status'); document.body.append(toast); }
  toast.replaceChildren(el('span', '', message));
  if (action) toast.append(button(actionLabel, actionLabel, () => { toast.hidden = true; action(); }));
  toast.hidden = false;
  clearTimeout(toastTimer);
  if (!action) toastTimer = setTimeout(() => { toast.hidden = true; }, 6500);
}
function setTaskStatus(task, status) {
  if (!task || task.approval !== 'accepted' || task.status === status) return;
  const wasComplete = task.completed;
  task.status = status;
  task.completed = status === 'complete';
  if (!task.completed) task.archived_at = null;
  if (task.completed && !wasComplete) task.completion_review_week = task.review_week;
  if (!task.completed && wasComplete) { task.review_week = task.completion_review_week; task.completion_review_week = null; }
  task.completedAt = task.completed ? new Date().toISOString() : null;
  if (task.completed) task.review_week = null;
  saveTasks(); render();
}

function renderWorkspaceControls() {
  let controls = document.querySelector('#workspaceControls');
  if (!controls) { controls = el('div', 'workspace-controls'); controls.id = 'workspaceControls'; document.querySelector('.pane-header').append(controls); }
  controls.replaceChildren();
  if (state.view === 'granola') return;
  const owners = el('div', 'owner-toggle');
  owners.setAttribute('role', 'group'); owners.setAttribute('aria-label', 'Task owner');
  const choices = [['mine', 'Mine'], ...state.members.filter(m => m.user_id !== state.user.id).map(m => [m.user_id, isWorkspaceOwner() && m.role === 'assistant' ? (state.members.filter(x => x.role === 'assistant').length === 1 ? 'EA' : m.display_name) : m.display_name]), ['all', 'All']];
  for (const [id, name] of choices) {
    const control = button(name, `Show ${name} tasks`, () => { state.preferences.ownerFilter = id; savePreferences(); render(); });
    control.setAttribute('aria-pressed', String(state.preferences.ownerFilter === id)); owners.append(control);
  }
  controls.append(owners);
  const mode = state.preferences.viewMode;
  controls.append(button(mode === 'board' ? '☷' : '▥', mode === 'board' ? 'Switch to list view' : 'Switch to board view', () => {
    state.preferences.viewMode = mode === 'board' ? 'list' : 'board'; savePreferences(); render();
  }));
}

function installStatusMenu(control, task) {
  control.setAttribute('aria-haspopup', 'menu');
  control.setAttribute('aria-expanded', 'false');
  if (task.approval !== 'accepted') { control.disabled = true; return; }
  const open = event => {
    event.preventDefault();
    if (state.suppressToggleTaskId === task.id) return;
    const row = control.closest('.task');
    if (row.classList.contains('is-status-closing')) return;
    if (control.getAttribute('aria-expanded') === 'true') { closeStatusPicker?.(); return; }
    closeStatusPicker?.();
    const menu = el('div', 'status-menu');
    menu.id = `status-picker-${task.id}`;
    menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', 'Task status');
    menu.setAttribute('aria-orientation', 'horizontal');
    const events = new AbortController();
    const close = (restoreFocus = false, afterClose) => {
      events.abort();
      control.setAttribute('aria-expanded', 'false'); control.removeAttribute('aria-controls');
      menu.setAttribute('aria-hidden', 'true');
      menu.querySelectorAll('button').forEach(choice => { choice.disabled = true; });
      row.classList.add('is-status-closing'); row.classList.remove('is-status-revealed');
      if (closeStatusPicker === close) closeStatusPicker = null;
      if (restoreFocus && control.isConnected) control.focus({ preventScroll: true });
      const finish = () => {
        menu.remove(); row.classList.remove('is-status-sliding', 'is-status-closing');
        row.style.removeProperty('--status-slide');
        afterClose?.();
      };
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) finish();
      else setTimeout(finish, 190);
    };
    closeStatusPicker = close;
    const choices = [];
    for (const [status, { label, color }] of Object.entries(TodoWorkflow.STATUSES)) {
      const choice = button('', `Set status to ${label}`, () => {
        const previous = task.status;
        control.style.setProperty('--status-color', color);
        close(false, () => {
          if (status !== previous) {
            setTaskStatus(state.tasks.find(t => t.id === task.id), status);
            if (status === 'complete') showToast('Task completed', 'Undo', () => setTaskStatus(state.tasks.find(t => t.id === task.id), previous));
          }
          document.querySelector(`.task[data-task-id="${task.id}"] .status-dot`)?.focus({ preventScroll: true });
        });
      }, 'status-choice quiet-button');
      choice.setAttribute('role', 'menuitemradio');
      choice.setAttribute('aria-checked', String(status === task.status));
      choice.tabIndex = status === task.status ? 0 : -1;
      const dot = el('span', 'status-swatch'); dot.style.background = color; dot.setAttribute('aria-hidden', 'true');
      choice.removeAttribute('title');
      choice.append(dot); menu.append(choice); choices.push(choice);
    }
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); close(true); return; }
      if (event.key === 'Tab') { close(true); return; }
      const current = choices.indexOf(document.activeElement);
      let next;
      if (['ArrowRight', 'ArrowDown'].includes(event.key)) next = (current + 1) % choices.length;
      if (['ArrowLeft', 'ArrowUp'].includes(event.key)) next = (current - 1 + choices.length) % choices.length;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = choices.length - 1;
      if (next != null) { event.preventDefault(); choices.forEach((c,i) => { c.tabIndex = i === next ? 0 : -1; }); choices[next].focus(); }
    });
    row.append(menu);
    const menuRect = menu.getBoundingClientRect(), anchor = control.getBoundingClientRect();
    row.style.setProperty('--status-slide', `${Math.max(0, menuRect.right - anchor.right)}px`);
    row.classList.add('is-status-sliding');
    // Read layout before opening so the title transitions from its resting position.
    row.getBoundingClientRect();
    row.classList.add('is-status-revealed');
    control.setAttribute('aria-expanded', 'true'); control.setAttribute('aria-controls', menu.id);
    choices.find(c => c.getAttribute('aria-checked') === 'true')?.focus({ preventScroll: true });
    document.addEventListener('pointerdown', event => { if (!menu.contains(event.target) && !control.contains(event.target)) close(); }, { capture: true, signal: events.signal });
    document.addEventListener('scroll', event => { if (!menu.contains(event.target)) close(); }, { capture: true, signal: events.signal });
    window.addEventListener('resize', () => close(), { signal: events.signal });
  };
  control.addEventListener('click', open);
  control.addEventListener('contextmenu', open);
  control.addEventListener('keydown', event => { if (['ArrowDown', 'F10'].includes(event.key)) open(event); });
}
function ownerSuperscript(task) {
  const member = state.members.find(m => m.user_id === task.owner_id);
  const initials = member?.role === 'owner' ? 'RZ' : member?.role === 'assistant' ? 'EA' : (member?.display_name || '?').split(/\s+/).map(n => n[0]).join('').slice(0,2).toUpperCase();
  const sup = el('sup', 'owner-superscript', initials);
  sup.title = `Owner: ${memberName(task.owner_id)}`;
  sup.setAttribute('aria-label', sup.title);
  return sup;
}
function appendInlineOwner(node, task) {
  const title = node.querySelector('.task-title');
  const editorRow = node.querySelector('.task-title-row');
  if (editorRow) { editorRow.prepend(ownerSuperscript(task)); return; }
  if (title.matches('button')) { title.prepend(ownerSuperscript(task)); return; }
  const wrapper = el('div', 'task-title-wrap');
  const display = el('div', 'task-title-display');
  display.setAttribute('aria-hidden', 'true');
  const text = document.createTextNode(title.value);
  display.append(ownerSuperscript(task), text);
  title.replaceWith(wrapper); wrapper.append(title, display);
  title.setAttribute('aria-description', `Owner: ${memberName(task.owner_id)}`);
  title.addEventListener('input', () => { text.nodeValue = title.value; });
  display.addEventListener('click', () => { if (title.matches('button')) title.click(); else title.focus(); });
}
function appendTaskAccessories(node, task) {
  if (task.approval !== 'accepted') node.querySelector('.task-title').readOnly = true;
  const meta = el('div', 'task-meta');
  if (state.preferences.ownerFilter === 'all') appendInlineOwner(node, task);
  if (task.due_date) {
    const due = el('time', 'due-date', new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(new Date(`${task.due_date}T12:00:00`)));
    due.dateTime = task.due_date; due.title = `Due ${task.due_date}`; meta.append(due);
  }
  updateSlackUnreadIndicator(node.querySelector('.task-title'), task);

  if (task.approval === 'pending') meta.prepend(el('span', 'detail-hint', 'Awaiting approval'));
  if (meta.childNodes.length) node.append(meta);
  if (state.expandedTaskId === task.id) node.append(renderTaskDetails(task));
  else if (task.attention_to) node.append(renderAttentionRequest(task));
}
function openTaskActions(task) {
  const dialog = el('dialog', 'workspace-dialog');
  dialog.append(el('h2', '', task.text));
  const name = textInput(task.text, async value => {
    if (!value.trim()) {
      if (canDeleteTask(task) && await deleteTask(task)) dialog.close();
      else name.value = task.text;
      return;
    }
    if (value.trim() !== task.text) await runTaskCommand(task, 'patch', { text: value.trim() });
  });
  name.disabled = task.approval !== 'accepted';
  dialog.append(field('Task name', name));
  const category = selectInput(state.categories.filter(c => !c.archived || c.id === task.category).map(c => [c.id, c.label]), task.category, async value => {
    await runTaskCommand(task, 'patch', { category: value }); dialog.close();
  });
  category.disabled = task.approval !== 'accepted';
  dialog.append(field('Move to category', category));
  for (const [index, link] of (task.supporting_links || []).entries()) {
    const row = el('div', 'task-action-link');
    row.append(el('span', '', link.label || link.url), button('Edit link', 'Edit supporting link', () => { dialog.close(); editLink(task, index); }), button('Remove link', 'Remove supporting link', async () => {
      if (await runTaskCommand(task, 'patch', { supporting_links: task.supporting_links.filter((_, i) => i !== index) })) dialog.close();
    })); dialog.append(row);
  }

  if (task.slack_post_token) dialog.append(button('Recover Slack discussion', 'Recover pending Slack discussion', () => recoverSlackDiscussion(task)));
  appendDiscussionActions(dialog, task);
  const actions = el('div', 'dialog-actions');
  if (task.completed && !TodoWorkflow.isCompletionArchived(task) && (task.owner_id === state.user.id || isWorkspaceOwner())) actions.append(button('Archive', 'Archive task', async () => { if (await runTaskCommand(task, 'archive')) dialog.close(); }));
  if (canDeleteTask(task)) actions.append(button('Delete', 'Delete task', async () => { if (await deleteTask(task)) dialog.close(); }));
  actions.append(button('Close', 'Close task actions', () => dialog.close()));
  dialog.append(actions);
  dialog.addEventListener('close', () => dialog.remove()); document.body.append(dialog); dialog.showModal();
}
function appendDiscussionActions(container, task) {
  if (task.visibility !== 'shared' || task.approval !== 'accepted') return;
  const slack = el('div', 'discussion-actions');
  if (!task.slack_managed) {
    if (task.discussion_url) slack.append(button('Replace Slack discussion', 'Replace Slack discussion', () => editDiscussion(task)), button('Unlink', 'Unlink Slack discussion', () => runTaskCommand(task, 'patch', { discussion_url: null })));
    else if (!state.slackAutoPost) slack.append(button('Start Slack conversation', 'Start Slack conversation', () => startSlackConversation(task)), button('Link existing conversation', 'Link existing Slack conversation', () => editDiscussion(task)));
    container.append(slack);
  }
  if (state.members.length > 1) container.append(button('Ask for input', 'Request task input', () => requestAttention(task)));
}

function field(label, input) {
  const wrapper = el('label', 'detail-field'); wrapper.append(el('span', '', label), input); return wrapper;
}
function selectInput(options, value, change) {
  const input = el('select');
  for (const [id, text] of options) { const option = el('option', '', text); option.value = id; input.append(option); }
  input.value = value ?? '';
  input.addEventListener('change', () => change?.(input.value)); return input;
}
function choiceInput(label, options, value, change, disabled, taskId) {
  const group = el('div', 'detail-choice-group');
  group.dataset.choiceId = taskId;
  group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-label', label);
  const locked = disabled || options.length < 2;
  group.setAttribute('aria-disabled', String(locked));
  if (options.length < 2) group.classList.add('is-single');
  let pending = false;
  const choices = options.map(([id, text]) => {
    const choice = button(text, text, async () => {
      if (locked || pending || id === value) return;
      const hadFocus = group.contains(document.activeElement);
      pending = true; group.setAttribute('aria-busy', 'true');
      choices.forEach(item => { item.disabled = true; });
      try { await change(id); }
      finally {
        pending = false; group.removeAttribute('aria-busy');
        choices.forEach(item => { item.disabled = locked; });
        if (hadFocus && document.activeElement === document.body) {
          const current = [...document.querySelectorAll('.detail-choice-group')].find(item => item.getAttribute('aria-label') === label && item.dataset.choiceId === taskId);
          current?.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
        }
      }
    }, 'detail-choice');
    choice.removeAttribute('title');
    choice.setAttribute('role', 'radio'); choice.setAttribute('aria-checked', String(id === value));
    choice.tabIndex = id === value ? 0 : -1; choice.disabled = locked;
    group.append(choice); return choice;
  });
  group.addEventListener('keydown', event => {
    if (locked || pending || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = choices.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : (index + (['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1) + choices.length) % choices.length;
    choices[next].focus(); choices[next].click();
  });
  return group;
}
function textInput(value, change, type = 'text') {
  const input = el('input'); input.type = type; input.value = value ?? '';
  input.addEventListener('change', () => change?.(input.value)); return input;
}
function canReassignTask(task) { return task.owner_id === state.user?.id || isWorkspaceOwner(); }
function canDeleteTask(task) { return task.owner_id === state.user?.id || isWorkspaceOwner(); }
async function deleteTask(task) {
  if (!canDeleteTask(task)) return;
  const result = await runTaskCommand(task, 'delete');
  if (result && state.expandedTaskId === task.id) state.expandedTaskId = null;
  render();
  return result;
}
function renderTaskDetails(task) {
  const details = el('section', 'task-details'); details.setAttribute('aria-label', 'Task details'); details.dataset.taskId = task.id;
  const update = (key, value) => runTaskCommand(task, 'patch', { [key]: value });
  const fields = el('div', 'detail-quick-controls');
  const assistants = state.members.filter(member => member.role === 'assistant').length;
  fields.append(choiceInput('Assignee', state.members.map(member => [member.user_id, member.role === 'assistant' && assistants === 1 ? 'EA' : member.display_name]), task.owner_id, value => update('owner_id', value), !canReassignTask(task) || task.approval !== 'accepted', task.id));
  fields.append(choiceInput('Visibility', [['private', 'Private'], ['shared', 'Shared']], task.visibility, value => update('visibility', value), task.owner_id !== state.user.id || task.approval !== 'accepted', task.id));
  fields.append(choiceInput('Weekly focus', [['week', 'This'], ['future', 'Next'], ['backlog', 'Backlog']], task.period, value => update('period', value), task.approval !== 'accepted', task.id));
  const due = field('Due date', textInput(task.due_date, value => update('due_date', value || null), 'date'));
  due.querySelector('input').disabled = task.approval !== 'accepted';
  if (task.due_date) fields.append(due);
  else {
    const addDate = button('+ Due date', 'Add due date', () => { addDate.replaceWith(due); const input = due.querySelector('input'); input.focus(); input.showPicker?.(); });
    addDate.disabled = task.approval !== 'accepted'; fields.append(addDate);
  }
  details.append(fields);
  // Keep imported provenance saved without repeating it in the note editor.
  const provenance = task.notes?.match(/^From Granola:[^\r\n]*(?:\r?\n|$)/)?.[0] || '';
  const noteText = (task.notes || '').slice(provenance.length);
  const notes = el('textarea', 'detail-notes'); notes.rows = 1; notes.value = noteText; notes.placeholder = 'Note'; notes.setAttribute('aria-label', 'Task notes');
  notes.disabled = task.approval !== 'accepted';
  notes.addEventListener('change', () => update('notes', provenance ? `${provenance.trimEnd()}${notes.value ? `\n${notes.value}` : ''}` : notes.value));
  notes.addEventListener('input', () => resizeTextArea(notes));
  if (noteText.trim()) { details.append(notes); requestAnimationFrame(() => resizeTextArea(notes)); }
  if (task.attention_to) details.append(renderAttentionRequest(task));
  const references = el('div', 'supporting-links');
  if (task.discussion_url) {
    const discussion = el('a', 'discussion-link', 'Slack thread');
    discussion.href = TodoWorkflow.safeURL(task.discussion_url, true) || '#';
    discussion.target = '_blank'; discussion.rel = 'noopener noreferrer';
    discussion.setAttribute('aria-label', 'Open Slack discussion');
    references.append(discussion);
  }
  const sourceCounts = new Map();
  for (const link of task.supporting_links || []) {
    if (link.url === task.discussion_url) continue;
    const row = el('div', 'supporting-link');
    const source = TodoWorkflow.linkSource(link.url);
    const count = (sourceCounts.get(source) || 0) + 1; sourceCounts.set(source, count);
    const anchor = el('a', '', `${source}${count > 1 ? ` ${count}` : ''}`);
    anchor.href = TodoWorkflow.safeURL(link.url) || '#'; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer';
    anchor.title = link.label || link.url; anchor.setAttribute('aria-label', `${source}: ${link.label || link.url}`);
    row.append(anchor); references.append(row);
  }
  if (task.approval === 'accepted') {
    references.append(button('+ Link', 'Add supporting link', () => editLink(task)));
    if (task.visibility === 'shared' && !task.attention_to && state.members.length > 1) references.append(button('Ask for input', 'Request task input', () => requestAttention(task)));
    if (!noteText.trim()) {
      const addNote = button('+ Note', 'Add a note', () => { details.insertBefore(notes, references); addNote.remove(); resizeTextArea(notes); notes.focus(); });
      references.append(addNote);
    }
  }
  if (canDeleteTask(task)) references.append(button('Delete', 'Delete task', () => deleteTask(task)));
  details.append(references);
  details.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); state.expandedTaskId = null; render(); } });
  return details;
}

function formDialog(title, build, submit, { submitLabel = 'Save' } = {}) {
  const dialog = el('dialog', 'workspace-dialog'); const form = el('form', 'workspace-form');
  const heading = el('h2', '', title); form.append(heading);
  const fields = build(form);
  const message = el('p', 'form-message'); message.setAttribute('role', 'status'); form.append(message);
  const actions = el('div', 'dialog-actions');
  const save = button(submitLabel, submitLabel, () => {}); save.type = 'submit';
  actions.append(save, button('Cancel', 'Cancel', () => dialog.close())); form.append(actions);
  form.addEventListener('submit', async event => {
    event.preventDefault(); save.disabled = true;
    try { const result = await submit(fields); if (result !== false) dialog.close(); }
    catch (error) { message.textContent = error.message; }
    finally { save.disabled = false; }
  });
  dialog.append(form); document.body.append(dialog); dialog.addEventListener('close', () => dialog.remove()); dialog.showModal();
  return dialog;
}
function editLink(task, index) {
  const original = task.supporting_links[index] || {};
  formDialog('Supporting link', form => {
    const label = textInput(original.label); const url = textInput(original.url, null, 'url'); url.required = true;
    form.append(field('Label', label), field('URL', url)); return { label, url };
  }, async ({ label, url }) => {
    const safe = TodoWorkflow.safeURL(url.value); if (!safe) throw new Error('Use an http or https link');
    const links = [...task.supporting_links]; const link = { label: label.value.trim(), url: safe };
    if (index == null) links.push(link); else links[index] = link;
    return Boolean(await runTaskCommand(task, 'patch', { supporting_links: links }));
  });
}
function editDiscussion(task) {
  formDialog('Link Slack conversation', form => {
    const url = textInput(task.discussion_url, null, 'url'); url.required = true; form.append(field('Slack message or thread URL', url));
    form.append(el('p', 'detail-hint', 'A link does not grant access to a private channel. Add any needed context to task notes.')); return url;
  }, async input => {
    const url = TodoWorkflow.safeURL(input.value, true); if (!url) throw new Error('Paste a Slack message or thread URL');
    return Boolean(await runTaskCommand(task, 'patch', { discussion_url: url }));
  });
}
function recoverSlackDiscussion(task) {
  formDialog('Recover Slack discussion', form => {
    const url = textInput('', null, 'url');
    form.append(el('p', 'detail-hint', 'Check the private Slack channel. Paste the posted message URL below, or leave it blank only after confirming no message was posted. This releases the pending post.'));
    form.append(field('Posted message URL', url)); return url;
  }, async input => {
    const url = input.value.trim() ? TodoWorkflow.safeURL(input.value, true) : null;
    if (input.value.trim() && !url) throw new Error('Paste a Slack message URL');
    await rpc('discussion_command', { task: task.id, action: url ? 'finish' : 'abort', token: task.slack_post_token, url });
    await syncFromRemote({ force: true });
  });
}
function attentionDestination(task) {
  const place = TodoWorkflow.isCompletionArchived(task) ? 'Archive' : task.review_week ? 'Monday Review' : task.period === 'week' ? 'This Week' : task.period === 'future' ? 'Next Week' : 'Backlog';
  return `${memberName(task.owner_id)} · ${place}`;
}
function viewAttentionTask(id) {
  const task = state.tasks.find(task => task.id === id); if (!task) return;
  state.view = 'all-week'; state.preferences.viewMode = 'list';
  state.preferences.ownerFilter = task.owner_id === state.user.id ? 'mine' : task.owner_id;
  state.expandedTaskId = id; state.backlogOpen = task.period === 'backlog'; state.archiveOpen = TodoWorkflow.isCompletionArchived(task);
  savePreferences(); render();
  requestAnimationFrame(() => elements.content.querySelector(`.task[data-task-id="${id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
}
async function clearAttentionRequest(task) {
  const result = await runTaskCommand(task, 'resolve_attention'); if (!result) return;
  const current = state.tasks.find(item => item.id === task.id);
  showToast(`Request cleared · ${attentionDestination(current || task)}`, 'View task', () => viewAttentionTask(task.id));
}
async function addAttentionTask(task) {
  const result = await runTaskCommand(task, 'add_to_my_tasks'); if (!result) return;
  viewAttentionTask(task.id);
}
function canAddAttentionTask(task) {
  return canReassignTask(task) && !task.completed && task.approval === 'accepted' && (task.owner_id !== state.user.id || task.review_week || task.period !== 'week');
}
function renderAttentionRequest(task) {
  const request = el('div', 'attention-request');
  request.append(el('p', 'attention-question', `${memberName(task.attention_by)}: ${task.attention_note}`));
  if ([task.attention_to, task.attention_by].includes(state.user.id)) {
    const actions = el('div', 'attention-actions');
    if (task.attention_to === state.user.id && canAddAttentionTask(task)) actions.append(button(task.owner_id === state.user.id ? 'Add to This Week' : 'Add to my tasks', 'Add attention task to my This Week', () => addAttentionTask(task)));
    const clearLabel = task.attention_to !== state.user.id ? 'Cancel request' : task.owner_id === state.user.id ? 'Clear request' : `Keep with ${memberName(task.owner_id)}`;
    actions.append(button(clearLabel, 'Clear input request and keep task assignment', () => clearAttentionRequest(task)));
    request.append(actions);
  }
  return request;
}
function renderResolvedAttention() {
  const seen = new Set();
  const recent = (state.attentionHistory || []).filter(event => {
    const task = state.tasks.find(task => task.id === event.task_id);
    if (!task || task.attention_to || seen.has(task.id) || Date.parse(event.created_at) < Date.now() - 7 * 86400000) return false;
    seen.add(task.id); return true;
  });
  if (!recent.length) return;
  const disclosure = el('details', 'attention-history'); disclosure.open = Boolean(state.attentionHistoryOpen);
  disclosure.addEventListener('toggle', () => { state.attentionHistoryOpen = disclosure.open; });
  disclosure.append(el('summary', '', 'Resolved requests'));
  for (const event of recent) {
    const task = state.tasks.find(task => task.id === event.task_id), row = el('div', 'resolved-attention-item'); row.dataset.taskId = task.id;
    row.append(button(task.text, `View resolved task: ${task.text}`, () => viewAttentionTask(task.id), 'resolved-attention-title'));
    row.append(el('p', 'resolved-attention-context', `${attentionDestination(task)}${event.changes?.attention_note?.from ? ` · ${event.changes.attention_note.from}` : ''}`));
    if (canAddAttentionTask(task)) row.append(button('Add to my tasks', 'Add resolved task to my This Week', () => addAttentionTask(task)));
    disclosure.append(row);
  }
  elements.content.append(disclosure);
}
function requestAttention(task) {
  const others = state.members.filter(member => member.user_id !== state.user.id);
  formDialog(others.length === 1 ? `Ask ${others[0].display_name}` : 'Ask for input', form => {
    const recipient = selectInput(others.map(member => [member.user_id, member.display_name]), others[0]?.user_id, () => {});
    const note = el('textarea'); note.rows = 3; note.required = true; note.maxLength = 500; note.setAttribute('aria-label', 'Question');
    if (others.length > 1) form.append(field('To', recipient));
    form.append(field('Question', note)); return { recipient, note };
  }, async ({ recipient, note }) => Boolean(await runTaskCommand(task, 'attention', { attention_to: recipient.value, attention_note: note.value })), { submitLabel: 'Request input' });
}

async function startSlackConversation(task) {
  await flushRemoteTasks(); if (saveRequested) return;
  try {
    const { data, error } = await supabaseClient.functions.invoke('slack-todo', { body: { action: 'start_discussion', task_id: task.id } });
    if (error) {
      const detail = typeof error.context?.json === 'function' ? await error.context.json().catch(() => null) : null;
      throw new Error(typeof detail?.error === 'string' ? detail.error : error.message);
    }
    if (data?.error) throw new Error(data.error);
    await syncFromRemote();
  } catch (error) { showToast(error.message || 'Connect Slack in workspace settings first'); }
}

function renderContextQueues() {
  // Requests directed at me remain visible even when filtering my own tasks.
  const attention = state.tasks.filter(t => t.attention_to === state.user.id && t.approval === 'accepted' && !TodoWorkflow.isCompletionArchived(t));
  if (attention.length) {
    const section = renderSection('Needs Attention', attention, {}); section.classList.add('attention-section'); elements.content.append(section);
  }
  renderResolvedAttention();
  const proposals = state.proposals.filter(p => state.tasks.some(t => t.id === p.task_id && (t.owner_id === state.user.id || isWorkspaceOwner())));
  const awaiting = state.tasks.filter(t => t.approval === 'pending' && t.user_id === state.user.id && t.owner_id !== state.user.id && !isWorkspaceOwner());
  if (awaiting.length) elements.content.append(renderSection('Awaiting approval', awaiting, {}));
  if (proposals.length) {
    const section = el('section', 'task-section contextual-queue'); section.append(el('div', 'section-heading', 'Inbox'));
    for (const proposal of proposals) {
      const task = state.tasks.find(t => t.id === proposal.task_id); const row = el('div', 'review-item');
      row.append(el('span', '', task.text), el('span', 'detail-hint', `${memberName(proposal.proposed_by)} proposed ${proposal.period === 'week' ? 'This Week' : proposal.period === 'future' ? 'Next Week' : 'Backlog'}`));
      const actions = el('div', 'review-actions');
      for (const [period, label] of [['week', 'This Week'], ['future', 'Next Week'], ['backlog', 'Backlog']]) actions.append(button(label, `Accept into ${label}`, () => runTaskCommand(task, 'review', { period })));
      if (isWorkspaceOwner()) for (const member of state.members.filter(m => m.role === 'assistant')) actions.append(button(`Delegate to ${member.display_name}`, `Delegate to ${member.display_name}`, () => runTaskCommand(task, 'review', { period: 'backlog', owner_id: member.user_id })));
      actions.append(button('Dismiss', 'Dismiss proposal', () => runTaskCommand(task, 'review', { decision: 'dismiss' })));
      row.append(actions); section.append(row);
    }
    elements.content.append(section);
  }
  const reviews = state.tasks.filter(t => t.review_week && !t.completed && t.approval === 'accepted' && belongsToScope(t));
  if (reviews.length) {
    const section = el('section', 'task-section contextual-queue'); section.append(el('div', 'section-heading', 'Monday Review'));
    for (const task of sortTasks(reviews)) {
      const row = renderTask(task, { draggable: false }); row.classList.add('review-task');
      const actions = el('div', 'review-actions');
      for (const [period, label] of [['week', 'This Week'], ['future', 'Next Week'], ['backlog', 'Backlog']]) actions.append(button(label, `Move to ${label}`, () => runTaskCommand(task, 'patch', { period })));
      row.append(actions); section.append(row);
    }
    elements.content.append(section);
  }
}
function renderBacklog() {
  const tasks = state.tasks.filter(t => belongsToScope(t) && t.period === 'backlog' && !t.completed && t.approval === 'accepted');
  const completed = getRecentCompletedTasks('backlog');
  if (!tasks.length && !completed.length && !state.showBacklog) return;
  const disclosure = el('details', 'backlog-section'); disclosure.open = Boolean(state.backlogOpen);
  disclosure.addEventListener('toggle', () => { state.backlogOpen = disclosure.open; }); disclosure.append(el('summary', '', `Backlog${tasks.length + completed.length ? ` ${tasks.length + completed.length}` : ''}`));
  disclosure.append(renderSection(null, tasks, { addable: state.view !== 'all-week', period: 'backlog', dropPeriod: 'backlog', tailTasks: completed })); elements.content.append(disclosure);
}
function renderArchive(tasks = getArchivedCompletedTasks()) {
  if (!tasks.length) return;
  const disclosure = el('details', 'archive-section');
  disclosure.open = Boolean(state.archiveOpen);
  disclosure.addEventListener('toggle', () => { state.archiveOpen = disclosure.open; });
  disclosure.append(el('summary', '', `Archive ${tasks.length}`));
  disclosure.append(renderSection(null, tasks, { muted: true, showCategoryPrefix: state.view === 'all-week' }));
  elements.content.append(disclosure);
}
let boardWeek = 'all';
function renderBoard() {
  const filter = selectInput([['all', 'Any week'], ['week', 'This Week'], ['future', 'Next Week'], ['backlog', 'Unscheduled']], boardWeek, value => { boardWeek = value; render(); });
  filter.className = 'board-week-filter'; filter.setAttribute('aria-label', 'Board weekly focus'); elements.content.append(filter);
  const board = el('div', 'status-board');
  const tasks = state.tasks.filter(t => belongsToScope(t) && t.approval === 'accepted' && !TodoWorkflow.isCompletionArchived(t) && !t.review_week && (boardWeek === 'all' || t.period === boardWeek));
  for (const [status, info] of Object.entries(TodoWorkflow.STATUSES)) {
    const column = el('section', 'board-column'); column.dataset.status = status;
    const heading = el('h2', '', info.label); const dot = el('span', 'mini-dot'); dot.style.background = info.color; heading.prepend(dot); column.append(heading);
    column.addEventListener('dragover', event => { event.preventDefault(); column.classList.add('drag-over'); });
    column.addEventListener('dragleave', () => column.classList.remove('drag-over'));
    column.addEventListener('drop', event => { event.preventDefault(); column.classList.remove('drag-over'); const id = event.dataTransfer.getData('text/plain'); setTaskStatus(state.tasks.find(t => t.id === id), status); });
    for (const task of sortTasks(tasks.filter(t => t.status === status))) {
      const card = el('article', 'board-card'); card.draggable = false;
      card.addEventListener('pointerdown', event => startTaskPointerDrag(event, task, card, 'board'));
      card.addEventListener('click', event => {
        if (state.suppressToggleTaskId === task.id) { event.preventDefault(); event.stopImmediatePropagation(); return; }
        if (!event.target.closest('textarea, input, button, a')) toggleTaskDetails(task);
      }, true);
      card.dataset.taskId = task.id;
      const name = createTaskTitleRow(task);
      if (state.preferences.ownerFilter === 'all') name.prepend(ownerSuperscript(task));
      updateSlackUnreadIndicator(name, task);
      card.addEventListener('keydown', event => {
        if (!event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        const statuses = Object.keys(TodoWorkflow.STATUSES);
        const next = statuses.indexOf(task.status) + (event.key === 'ArrowRight' ? 1 : -1);
        if (next < 0 || next >= statuses.length) return;
        setTaskStatus(task, statuses[next]);
        document.querySelector(`.board-card[data-task-id="${task.id}"] .task-details-toggle`)?.focus({ preventScroll: true });
      });
      card.append(name);
      column.append(card);
    }
    board.append(column);
  }
  const expanded = tasks.find(t => t.id === state.expandedTaskId);
  if (expanded) {
    const panel = el('section', 'board-task-details'); const heading = el('h2'); heading.append(button(expanded.text, `Close task: ${expanded.text}`, () => { state.expandedTaskId = null; render(); })); panel.append(heading, renderTaskDetails(expanded));
    elements.content.append(panel);
  }
  elements.content.append(board);
  renderArchive(getArchivedCompletedTasks().filter(t => boardWeek === 'all' || t.period === boardWeek));
}
function openLinkedTask() {
  const id = new URL(location.href).searchParams.get('task'); if (!id || state.linkHandled) return;
  const task = state.tasks.find(t => t.id === id); state.linkHandled = true;
  if (!task) { showToast('Task unavailable'); return; }
  state.view = 'all-week'; state.preferences.ownerFilter = 'all'; state.expandedTaskId = task.id;
  if (TodoWorkflow.isCompletionArchived(task)) {
    state.archiveOpen = true; render();
  } else if (task.period === 'backlog' || task.review_week || task.approval !== 'accepted') {
    elements.content.prepend(renderSection(null, [task], {}));
  } else render();
}

async function persistCategories() {
  if (!isWorkspaceOwner()) return;
  for (const [index, category] of state.categories.entries()) {
    try { await rpc('workspace_command', { w: state.workspace.id, action: 'category', payload: { ...category, sort_order: index } }); }
    catch (error) { showToast(error.message); return; }
  }
}
function renderWorkspaceSettings() {
  document.querySelector('#workspaceSettings')?.remove();
  const panel = el('section', 'workspace-settings'); panel.id = 'workspaceSettings'; panel.append(el('h2', '', 'Workspace'));
  const categoryEditor = document.querySelector('.category-list');
  categoryEditor.querySelectorAll('input,button').forEach(input => { input.disabled = !isWorkspaceOwner(); });
  elements.addCategory.hidden = !isWorkspaceOwner();
  for (const member of state.members) {
    const row = el('div', 'member-row'); row.append(el('span', '', `${member.display_name} · ${member.role}`));
    if (isWorkspaceOwner() && member.user_id !== state.user.id) row.append(button('Remove', `Remove ${member.display_name}`, async () => {
      await rpc('workspace_command', { w: state.workspace.id, action: 'remove_member', payload: { user_id: member.user_id } });
      await syncFromRemote(); renderWorkspaceSettings(); showToast('Access removed. Shared tasks and history are preserved.');
    }));
    panel.append(row);
  }
  if (isWorkspaceOwner()) {
    panel.append(button('+ Invite member', 'Invite workspace member', () => {
      formDialog('Invite assistant', form => { const email = textInput('', null, 'email'); email.required = true; form.append(field('Email', email)); return email; }, async email => {
        const result = await rpc('workspace_command', { w: state.workspace.id, action: 'invite', payload: { email: email.value } });
        const url = new URL(location.href); url.search = ''; url.searchParams.set('invite', result.token);
        // Mac app invites must point at the deployed web app.
        const base = localStorage.getItem('todo-web-url') || DEFAULT_WEB_APP_URL;
        if (!base && (location.hostname === '127.0.0.1' || location.hostname === 'localhost' || location.hostname.includes('tauri') || !location.protocol.startsWith('http'))) throw new Error('Set the deployed Web app URL in workspace settings first.');
        if (base) { const web = new URL(base); web.searchParams.set('invite', result.token); url.href = web.href; }
        showCopyDialog('Invitation link', url.href, 'Send this link to the invited email address. It expires in seven days.'); return true;
      });
    }));
    panel.append(field('Your name', textInput(memberName(state.user.id), async value => {
      await rpc('workspace_command', { w: state.workspace.id, action: 'rename', payload: { display_name: value } }); await syncFromRemote(); renderWorkspaceSettings();
    })));
    panel.append(field('Timezone', textInput(state.workspace.timezone, async value => {
      try { await rpc('workspace_command', { w: state.workspace.id, action: 'timezone', payload: { timezone: value } }); state.workspace.timezone = value; }
      catch (error) { showToast(error.message); }
    })));
    panel.append(field('Web app URL', textInput(localStorage.getItem('todo-web-url') || DEFAULT_WEB_APP_URL, value => {
      const url = TodoWorkflow.safeURL(value); if (url) localStorage.setItem('todo-web-url', url); else showToast('Enter the deployed web app URL');
    }, 'url')));
    panel.append(button('Share selected private tasks', 'Bulk share private tasks', () => bulkShare()));
    panel.append(button('Restore local category names', 'Restore category names from this device', async () => {
      // Preserve custom names from the old local-only category settings, without unarchiving.
      const local = loadCategories();
      state.categories = state.categories.map(c => { const saved = local.find(x => x.id === c.id); return saved ? { ...c, label: saved.label, abbreviation: saved.abbreviation } : c; });
      await persistCategories(); renderCategorySettings(); renderWorkspaceSettings(); render();
    }));
    panel.append(button('Slack connection', 'Configure Slack connection', () => configureSlack()));
    const invites = el('details'); invites.append(el('summary', '', 'Pending invitations'));
    invites.addEventListener('toggle', async () => {
      if (!invites.open || invites.dataset.loaded) return;
      const { data, error } = await supabaseClient.from('workspace_invitations').select('id,email,expires_at').eq('workspace_id', state.workspace.id).is('accepted_at', null).is('revoked_at', null).gt('expires_at', new Date().toISOString());
      if (error) return showToast(error.message);
      invites.dataset.loaded = 'true';
      for (const invite of data) { const row = el('p', '', invite.email); row.append(button('Revoke', 'Revoke invitation', async () => {
        await rpc('workspace_command', { w: state.workspace.id, action: 'revoke_invite', payload: { id: invite.id } }); row.remove();
      })); invites.append(row); }
    }); panel.append(invites);
  }
  const sort = selectInput([['manual', 'Manual'], ['status', 'Status'], ['due', 'Due date'], ['name', 'Name'], ['created', 'Recently added'], ['updated', 'Recently updated']], state.preferences.sortBy, value => {
    state.preferences.sortBy = value; state.preferences.sortDesc = ['created', 'updated'].includes(value); savePreferences(); render();
  });
  panel.append(field('Task sorting', sort));
  panel.append(button('Open Backlog', 'Open backlog', () => { if (state.view === 'granola') state.view = state.categories.find(c => !c.archived)?.id || 'soft-services'; state.showBacklog = true; state.backlogOpen = true; elements.settingsDialog.close(); render(); }));
  const guide = el('a', '', 'EA guide');
  guide.href = `${DEFAULT_WEB_APP_URL.replace(/\/$/, '')}/guide.html`;
  guide.target = '_blank'; guide.rel = 'noopener';
  panel.append(guide);
  panel.append(button('Sign out', 'Sign out', async () => {
    await flushRemoteTasks(); if (saveRequested) return showToast('Save pending changes before signing out');
    elements.settingsDialog.close(); await supabaseClient.auth.signOut(); clearAccount();
  }));
  document.querySelector('.settings-panel').append(panel);
}
function showCopyDialog(title, value, hint) {
  const dialog = el('dialog', 'workspace-dialog'); dialog.append(el('h2', '', title), el('p', 'detail-hint', hint));
  const input = el('textarea'); input.value = value; input.readOnly = true; input.rows = 4; input.setAttribute('aria-label', title); dialog.append(input);
  dialog.append(button('Copy', 'Copy link', async () => { try { await navigator.clipboard.writeText(value); showToast('Copied'); } catch { input.select(); } }), button('Close', 'Close', () => dialog.close()));
  dialog.addEventListener('close', () => dialog.remove()); document.body.append(dialog); dialog.showModal();
}
function bulkShare() {
  const privateTasks = state.tasks.filter(t => t.visibility === 'private' && t.owner_id === state.user.id);
  formDialog('Share private tasks', form => {
    form.append(el('p', 'detail-hint', 'Selected tasks, including their notes, links, and history, will become visible to workspace members.'));
    return privateTasks.map(task => { const input = el('input'); input.type = 'checkbox'; const label = el('label', 'share-choice'); label.append(input, el('span', '', task.text)); form.append(label); return { input, task }; });
  }, async choices => {
    for (const { input, task } of choices) if (input.checked) { if (!await runTaskCommand(task, 'patch', { visibility: 'shared' })) return false; }
    showToast('Selected tasks shared');
  });
}
function configureSlack() {
  formDialog('Slack connection', form => {
    form.append(el('p', 'detail-hint', 'Install the Slack app and add its bot to your private 1:1 channel. Credentials are stored in server secrets.'));
    const team = textInput(''); const channel = textInput(''); const slackUser = textInput('');
    const member = selectInput(state.members.map(m => [m.user_id, m.display_name]), state.user.id, () => {});
    form.append(field('Slack workspace ID', team), field('Private channel ID', channel), field('Member', member), field('Slack member ID', slackUser));
    return { team, channel, slackUser, member };
  }, async ({ team, channel, slackUser, member }) => {
    await rpc('workspace_command', { w: state.workspace.id, action: 'slack_config', payload: { team_id: team.value.trim(), channel_id: channel.value.trim(), slack_user_id: slackUser.value.trim(), user_id: member.value } });
  });
}
function clearAccount() {
  sessionGeneration++;
  state.slackUnread.clear(); unreadCheckedAt = 0;
  document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
  clearTimeout(state.syncTimer); state.syncTimer = null; saveRequested = false;
  state.tasks = []; state.snapshot.clear(); state.workspace = null; state.members = []; state.proposals = []; state.attentionHistory = [];
  state.user = null; state.isSyncing = false; state.preferencesLoaded = false; state.expandedTaskId = null;
  elements.content.replaceChildren(); elements.viewTabs.replaceChildren();
  document.querySelector('#workspaceToast')?.remove(); document.body.classList.add('auth-pending'); setAuthMode();
  elements.authPassword.value = '';
  document.querySelector('#createWorkspace').hidden = true;
  document.querySelector('#authSignOut').hidden = true;
}
async function unlockApp() {
  document.querySelector('#authSignOut').hidden = false;
  state.tasks = []; state.snapshot.clear();
  state.preferencesLoaded = false;
  initializeApp();
  const token = new URL(location.href).searchParams.get('invite');
  if (token) {
    try {
      const invitation = await rpc('workspace_command', { w: null, action: 'accept_invite', payload: { token, display_name: state.user.email.split('@')[0] } });
      state.workspace = { id: invitation.workspace_id };
      const url = new URL(location.href); url.searchParams.delete('invite'); history.replaceState({}, '', url);
    } catch (error) { elements.authMessage.textContent = error.message; return; }
  }
  await syncFromRemote();
}
async function handleAuthSubmit(event) {
  event.preventDefault();
  const login = elements.authLogin.value.trim(); const email = getEmailForLogin(login); const password = elements.authPassword.value;
  if (!login || !password) { elements.authMessage.textContent = 'Enter your email and password'; return; }
  elements.authSubmit.disabled = true;
  try {
    const method = elements.authForm.dataset.signup ? 'signUp' : 'signInWithPassword';
    const { data, error } = await supabaseClient.auth[method]({ email, password });
    if (error) throw error;
    if (!data.session) { elements.authMessage.textContent = 'Check your email to confirm your account, then return to this invitation and sign in.'; return; }
    state.user = data.user; localStorage.setItem(LOGIN_NAME_STORAGE_KEY, login);
    elements.authMessage.textContent = ''; elements.authPassword.value = ''; await unlockApp();
  } catch (error) { elements.authMessage.textContent = error.message || 'Check email/password'; }
  finally { elements.authSubmit.disabled = false; }
}
async function initializeAuth() {
  setAuthMode(); elements.authForm.addEventListener('submit', handleAuthSubmit);
  const create = button('Create workspace', 'Create workspace', async () => {
    try {
      const result = await rpc('workspace_command', { w: null, action: 'create_workspace', payload: { display_name: state.user.email.split('@')[0] } });
      state.workspace = { id: result.workspace_id }; create.hidden = true; await syncFromRemote({ force: true });
    } catch (error) { elements.authMessage.textContent = error.message; }
  }); create.id = 'createWorkspace'; create.hidden = true;
  const signOut = button('Sign out', 'Sign out', async () => { await supabaseClient.auth.signOut(); clearAccount(); }); signOut.id = 'authSignOut'; signOut.hidden = true;
  elements.authForm.append(create, signOut);
  if (new URL(location.href).searchParams.has('invite')) {
    elements.authTitle.textContent = 'Join workspace';
    elements.authForm.append(button('Create an account', 'Create an account for this invitation', () => {
      const signup = !elements.authForm.dataset.signup;
      elements.authForm.dataset.signup = signup ? 'true' : '';
      elements.authSubmit.textContent = signup ? 'Create account' : 'Unlock';
      elements.authPassword.autocomplete = signup ? 'new-password' : 'current-password';
    }));
  }
  if (!supabaseClient) { elements.authMessage.textContent = 'Could not load Supabase. Check your connection and reload.'; return; }
  supabaseClient.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') clearAccount();
    else if (session && state.user && session.user.id !== state.user.id) { clearAccount(); state.user = session.user; setTimeout(unlockApp, 0); }
  });
  const { data, error } = await supabaseClient.auth.getSession();
  if (error) { elements.authMessage.textContent = error.message; return; }
  if (data.session) { state.user = data.session.user; await unlockApp(); }
  else (elements.authLogin.value ? elements.authPassword : elements.authLogin).focus();
}
initializeAuth();
