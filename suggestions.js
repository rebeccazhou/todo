// Granola suggestions stay separate from tasks until explicitly accepted.
(function () {
  const logic = globalThis.GranolaSuggestions;
  let apiKey = '';
  let busy = false;
  let suggestions = [];
  let account = null;
  let reviewFilter = 'pending';
  let syncState = {};
  let accepting = false;
  let keySaved = false;
  let keyLoading = false;
  let keyError = '';
  let keyVersion = 0;
  let keyReady = Promise.resolve();
  const nativeInvoke = globalThis.__TAURI__?.core?.invoke;
  let keyQueue = Promise.resolve();
  function invokeKey(command, args) {
    const operation = keyQueue.then(() => nativeInvoke(command, args));
    keyQueue = operation.catch(() => {});
    return operation;
  }
  const panel = document.querySelector('#suggestionsPanel');
  const list = document.querySelector('#suggestionsList');
  const status = document.querySelector('#suggestionsStatus');
  const count = document.querySelector('#suggestionsCount');
  const names = document.querySelector('#granolaNames');
  const syncButton = document.querySelector('#granolaSync');
  const keyInput = document.querySelector('#granolaKey');
  const saveKeyButton = document.querySelector('#granolaSaveKey');
  const clearKeyButton = document.querySelector('#granolaClearKey');
  const keyStatus = document.querySelector('#granolaKeyStatus');
  const keyHelp = document.querySelector('#granolaKeyHelp');
  const autoSync = document.querySelector('#granolaAutoSync');
  const connection = document.querySelector('#granolaConnection');
  const syncLabel = document.querySelector('#suggestionsSyncState');
  const pendingFilter = document.querySelector('#suggestionsPending');
  const reviewedFilter = document.querySelector('#suggestionsReviewed');
  saveKeyButton.textContent = nativeInvoke ? 'Save key' : 'Save key for this session';
  keyHelp.textContent = nativeInvoke
    ? 'Use a personal API key from Granola → Settings → Connectors → API keys. Requires Granola Business or Enterprise. Save once in macOS Keychain; your key stays available after quitting or restarting until you clear it.'
    : 'Use a personal API key from Granola → Settings → Connectors → API keys. Requires Granola Business or Enterprise. The browser keeps your key for this session. The Mac app can save it in macOS Keychain.';
  const ownTasks = () => state.tasks.filter((task) => !task.owner_id || task.owner_id === state.user?.id);
  const storageKey = () => `granola-suggestions-v1:${account}`;
  const storage = () => localStorage.setItem(storageKey(), JSON.stringify(suggestions));
  const label = (tag, text, className) => { const node = document.createElement(tag); node.textContent = text; if (className) node.className = className; return node; };
  function identify() {
    const user = state.user?.id ?? 'local';
    if (user === account) return;
    account = user;
    reviewFilter = 'pending'; status.textContent = '';
    apiKey = '';
    keySaved = false; keyError = ''; keyLoading = false;
    const version = ++keyVersion;
    keyInput.value = '';
    try { suggestions = JSON.parse(localStorage.getItem(storageKey())) ?? []; } catch { suggestions = []; }
    names.value = localStorage.getItem(`${storageKey()}:names`) ?? '';
    try { syncState = JSON.parse(localStorage.getItem(`${storageKey()}:sync`)) || {}; } catch { syncState = {}; }
    autoSync.checked = localStorage.getItem(`${storageKey()}:auto`) !== 'false';
    if (nativeInvoke && user !== 'local') {
      keyLoading = true;
      keyReady = invokeKey('granola_key_load', { account: user }).then((savedKey) => {
        if (account !== user || version !== keyVersion) return;
        if (savedKey && !keyInput.value.trim()) {
          apiKey = savedKey; keyInput.value = savedKey; keySaved = true;
        }
      }).catch((error) => {
        if (account === user && version === keyVersion) keyError = String(error);
      }).finally(() => {
        if (account === user && version === keyVersion) { keyLoading = false; updateKeyStatus(); }
      });
    } else { keyReady = Promise.resolve(); }
    updateKeyStatus();
  }
  function updateKeyStatus() {
    const changed = keyInput.value.trim() && keyInput.value.trim() !== apiKey;
    keyStatus.textContent = keyLoading ? 'Loading saved key…' : keyError || (changed ? 'Unsaved key' : keySaved ? 'Saved in macOS Keychain' : apiKey ? 'Key saved for this session' : 'No saved key');
    clearKeyButton.disabled = !apiKey && !keyInput.value;
  }
  async function saveKey() {
    const entered = keyInput.value.trim();
    if (!entered) { status.textContent = 'Paste your Granola API key first.'; return false; }
    const savingFor = account;
    const version = ++keyVersion;
    keyLoading = false; keyError = ''; keySaved = false;
    apiKey = entered;
    keyInput.value = entered;
    updateKeyStatus();
    if (nativeInvoke) {
      saveKeyButton.disabled = true;
      try {
        await invokeKey('granola_key_save', { account: savingFor, apiKey: entered });
        if (account !== savingFor || version !== keyVersion) return false;
        keySaved = true;
      } catch (error) {
        if (account !== savingFor || version !== keyVersion) return false;
        keyError = `${String(error)} Your entered key is still here.`;
        status.textContent = keyError;
        return false;
      } finally { saveKeyButton.disabled = false; updateKeyStatus(); }
    }
    return true;
  }
  function syncMetadata() {
    localStorage.setItem(`${storageKey()}:sync`, JSON.stringify(syncState));
  }
  function updateBadge() {
    const pending = suggestions.filter(item => item.status === 'pending');
    count.textContent = pending.length || '';
    const tab = document.querySelector('[data-view="granola"]');
    if (tab) {
      const unread = pending.some(item => !item.seen);
      tab.querySelector('.view-tab-count').textContent = pending.length || '';
      tab.querySelector('.inbox-dot').hidden = !unread;
      tab.setAttribute('aria-label', `Granola, ${pending.length} to review${unread ? ', new suggestions' : ''}`);
    }
    pendingFilter.setAttribute('aria-pressed', String(reviewFilter === 'pending'));
    reviewedFilter.setAttribute('aria-pressed', String(reviewFilter === 'reviewed'));
    const last = syncState.lastSuccess ? `Last synced ${new Date(syncState.lastSuccess).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Ready to sync';
    syncLabel.textContent = busy ? 'Checking your meeting notes…' : `${autoSync.checked ? 'Hourly while Todo is open' : 'Automatic sync paused'} · ${last}`;
    syncButton.disabled = busy;
    syncButton.textContent = busy ? 'Syncing…' : 'Sync now';
  }
  function appendTab(nav) {
    identify();
    const tab = label('button', '', 'view-tab granola-tab');
    tab.type = 'button'; tab.dataset.view = 'granola';
    tab.classList.toggle('active', state.view === 'granola');
    const dot = label('span', '', 'inbox-dot'); dot.setAttribute('aria-hidden', 'true');
    tab.append(label('span', 'Granola'), label('span', '', 'view-tab-count'), dot);
    tab.addEventListener('click', () => setView('granola'));
    nav.append(tab); updateBadge();
  }
  function renderSuggestions(force = false) {
    identify();
    updateBadge();
    maybeAutoSync();
    if (state.view !== 'granola') return;
    if (!force && panel.contains(document.activeElement) && document.activeElement?.matches('input,textarea,select')) return;
    let changed = false;
    const aliases = names.value.split(',').map(name => name.trim()).filter(Boolean);
    for (const item of suggestions) {
      if (item.status === 'pending' && item.taskId && state.snapshot?.has(item.taskId)) { item.status = 'accepted'; changed = true; }
      if (item.status === 'pending' && !item.taskId && !item.ownershipOverride && logic.actionOwnership(item.originalText || item.text, aliases, item.details || '') === 'other') { item.status = 'excluded'; item.exclusionReason = 'other_owner'; changed = true; }
      if (item.status === 'pending' && !item.seen) { item.seen = true; changed = true; }
    }
    const activeCategories = state.categories.filter(category => !category.archived);
    const visible = suggestions.filter(item => reviewFilter === 'pending' ? item.status === 'pending' : item.status !== 'pending');
    list.replaceChildren();
    if (!visible.length) {
      const empty = label('div', '', 'inbox-empty');
      empty.append(label('p', reviewFilter === 'reviewed' ? 'Nothing reviewed yet.' : apiKey ? 'Nothing to review.' : 'Connect Granola to get started.', 'inbox-empty-title'));
      list.append(empty);
    }
    for (const item of visible) {
      if (!activeCategories.some(category => category.id === item.category)) {
        item.category = logic.guessCategory(item, state.categories, ownTasks()); changed = true;
      }
      const card = label('article', '', 'suggestion-card'); card.dataset.suggestionId = item.id;
      const source = logic.safeUrl(item.sourceUrl);
      const metadata = label('div', '', 'suggestion-metadata');
      const attribution = label(source ? 'a' : 'span', item.meetingTitle || 'Meeting action items', 'suggestion-source');
      if (source) { attribution.href = source; attribution.target = '_blank'; attribution.rel = 'noopener noreferrer'; }
      metadata.append(attribution);
      const date = new Date(item.meetingAt || item.createdAt || item.receivedAt);
      if (!Number.isNaN(date.getTime())) metadata.append(label('span', date.toLocaleDateString([], { month: 'short', day: 'numeric' })));
      card.append(metadata);
      if (item.status !== 'pending') {
        card.append(label('p', item.text, 'suggestion-reviewed-title'));
        const categoryName = state.categories.find(category => category.id === item.category)?.label || 'your list';
        const history = label('div', '', 'suggestion-controls');
        history.append(label('span', item.status === 'accepted' ? `Accepted · ${categoryName}` : item.status === 'excluded' ? (item.exclusionReason === 'other_owner' ? 'Assigned elsewhere' : 'Not in latest sync') : 'Cleared', 'suggestion-outcome'));
        if (item.status !== 'accepted') {
          const restore = label('button', 'Restore', 'quiet-button'); restore.type = 'button';
          restore.addEventListener('click', () => { if (item.status === 'excluded') item.ownershipOverride = true; item.status = 'pending'; item.seen = true; storage(); renderSuggestions(true); });
          history.append(restore);
        }
        card.append(history); list.append(card); continue;
      }
      const title = document.createElement('textarea');
      title.className = 'suggestion-text'; title.rows = 2; title.value = item.text; title.setAttribute('aria-label', 'Suggested todo');
      title.addEventListener('input', () => { item.text = title.value; storage(); });
      card.append(title);
      let actionDetails;
      if (item.details) {
        actionDetails = document.createElement('textarea'); actionDetails.className = 'detail-notes suggestion-context'; actionDetails.rows = 1; actionDetails.value = item.details; actionDetails.setAttribute('aria-label', 'Action details');
        actionDetails.addEventListener('input', () => { item.details = actionDetails.value; storage(); resizeTextArea(actionDetails); });
        card.append(actionDetails); requestAnimationFrame(() => resizeTextArea(actionDetails));
      }
      requestAnimationFrame(() => resizeTextArea(title));
      const match = logic.matchTask(item.text, ownTasks());
      const duplicateSuggestion = suggestions.find(other => other.id !== item.id && other.status === 'pending' && logic.normalize(other.text) === logic.normalize(item.text) && suggestions.indexOf(other) < suggestions.indexOf(item));
      const unsavedTask = item.taskId && state.tasks.some(task => task.id === item.taskId) && !state.snapshot?.has(item.taskId);
      if (match && !unsavedTask) card.append(label('p', `${match.exact ? 'Already' : 'Possibly'} ${match.task.completed ? 'completed' : 'on your list'}: ${match.task.text}`, 'suggestion-match'));
      if (duplicateSuggestion) card.append(label('p', 'Also suggested by another meeting.', 'suggestion-match'));
      const controls = label('div', '', 'suggestion-controls');
      const category = document.createElement('select'); category.setAttribute('aria-label', 'Suggested category');
      category.title = 'Suggested category — change before accepting';
      for (const entry of activeCategories) { const option = label('option', entry.label); option.value = entry.id; category.append(option); }
      category.value = item.category;
      category.addEventListener('change', () => { item.category = category.value; storage(); });
      const period = document.createElement('select'); period.setAttribute('aria-label', 'Todo timing');
      for (const [value, text] of [['week', 'This Week'], ['future', 'Next Week'], ['backlog', 'Backlog']]) { const option = label('option', text); option.value = value; period.append(option); }
      period.value = item.period || 'week';
      period.addEventListener('change', () => { item.period = period.value; storage(); });
      const visibility = choiceInput('Suggestion visibility', [['shared', 'Shared'], ['private', 'Private']], item.visibility || 'shared', value => { item.visibility = value; storage(); renderSuggestions(true); }, false, item.id);
      const add = label('button', unsavedTask ? 'Retry save' : match?.exact || duplicateSuggestion ? 'Already tracked' : match ? 'Accept as separate task' : item.ownership === 'unspecified' ? 'Accept as mine' : 'Accept', 'suggestion-accept'); add.type = 'button';
      add.disabled = Boolean((match?.exact && !unsavedTask) || duplicateSuggestion || !category.value);
      add.addEventListener('click', async () => {
        if (accepting || item.status !== 'pending') return;
        const text = title.value.trim();
        const existing = item.taskId && state.tasks.find(task => task.id === item.taskId);
        if (!text || !category.value || (logic.matchTask(text, ownTasks())?.exact && !existing)) { renderSuggestions(true); return; }
        accepting = true; add.disabled = true; add.textContent = 'Saving…';
        category.disabled = true; period.disabled = true; title.disabled = true; clear.disabled = true;
        if (actionDetails) actionDetails.disabled = true;
        visibility.querySelectorAll('button').forEach(choice => { choice.disabled = true; });
        const startedFor = account;
        try {
          if (!existing) {
            const task = createTask(text, category.value, period.value);
            task.notes = item.details || '';
            task.owner_id = state.user.id; task.visibility = item.visibility || 'shared'; task.approval = 'accepted';
            task.supporting_links = source ? [{ label: item.meetingTitle || 'Granola note', url: source }] : [];
            item.taskId = task.id; state.tasks.push(task); storage(); saveTasks();
          } else {
            Object.assign(existing, { text, category: category.value, period: period.value, visibility: item.visibility || 'shared', notes: item.details || existing.notes || '' });
            saveTasks();
          }
          await flushRemoteTasks();
          if (account !== startedFor) return;
          if (!state.snapshot.has(item.taskId)) { status.textContent = 'The task has not saved yet. Retry save when your connection is back.'; return; }
          item.status = 'accepted'; item.text = text; item.category = category.value; item.period = period.value;
          storage(); status.textContent = ''; render();
        } finally { accepting = false; renderSuggestions(true); }
      });
      const clear = label('button', 'Clear', 'quiet-button'); clear.type = 'button';
      clear.addEventListener('click', () => { item.status = 'dismissed'; storage(); renderSuggestions(true); });
      controls.append(category, period, visibility, add, clear); card.append(controls); list.append(card);
    }
    if (changed) storage();
    updateBadge();
  }
  function ingest(items) {
    let added = 0;
    for (const item of items) {
      if (!item.text?.trim()) continue;
      const id = `${item.meetingId || 'pasted'}:${logic.normalize(item.text)}`;
      if (suggestions.some(existing => existing.id === id)) continue;
      suggestions.push({ ...item, id, originalText: item.text, status: 'pending', seen: false, receivedAt: new Date().toISOString(), category: logic.guessCategory(item, state.categories, ownTasks()) }); added++;
    }
    storage(); renderSuggestions(); return added;
  }
  pendingFilter.addEventListener('click', () => { reviewFilter = 'pending'; renderSuggestions(true); });
  reviewedFilter.addEventListener('click', () => { reviewFilter = 'reviewed'; renderSuggestions(true); });
  autoSync.addEventListener('change', () => { localStorage.setItem(`${storageKey()}:auto`, String(autoSync.checked)); updateBadge(); maybeAutoSync(); });
  keyInput.addEventListener('input', updateKeyStatus);
  saveKeyButton.addEventListener('click', async () => {
    identify();
    const savingFor = account;
    await keyReady;
    if (account !== savingFor) return;
    if (await saveKey()) {
      localStorage.setItem(`${storageKey()}:names`, names.value);
      status.textContent = '';
      maybeAutoSync();
    }
  });
  clearKeyButton.addEventListener('click', async () => {
    identify();
    const clearingFor = account;
    await keyReady;
    if (account !== clearingFor) return;
    const version = ++keyVersion;
    if (nativeInvoke) {
      try { await invokeKey('granola_key_clear', { account: clearingFor }); }
      catch (error) { if (account === clearingFor && version === keyVersion) { keyError = String(error); status.textContent = keyError; updateKeyStatus(); } return; }
    }
    if (account !== clearingFor || version !== keyVersion) return;
    apiKey = ''; keyInput.value = ''; keySaved = false; keyError = ''; updateKeyStatus();
    status.textContent = '';
  });
  async function syncMeetings(automatic = false) {
    if (busy) return;
    busy = true; syncButton.disabled = true;
    let cursor = null, total = 0, failed = 0, scanned = 0;
    try {
      identify();
      const startedFor = account;
      await keyReady;
      if (account !== startedFor) return;
      if (!automatic && keyInput.value.trim() && (!keySaved || keyInput.value.trim() !== apiKey) && !await saveKey()) return;
      if (account !== startedFor) return;
      const aliases = names.value.split(',').map((name) => name.trim()).filter(Boolean);
      if (automatic && (!apiKey || !aliases.length || !state.user || !state.workspace)) return;
      if (!apiKey) { status.textContent = 'Enter your Granola API key above.'; connection.open = true; keyInput.focus(); return; }
      if (!aliases.length) { status.textContent = 'Enter your name in Connection & sync.'; connection.open = true; names.focus(); return; }
      localStorage.setItem(`${storageKey()}:names`, names.value);
      syncState.lastAttempt = Date.now(); syncMetadata();
      status.textContent = ''; updateBadge();
      const requestKey = apiKey;
      const requestVersion = keyVersion;
      do {
        const { data, error } = await supabaseClient.functions.invoke('granola-suggestions', { body: { apiKey: requestKey, aliases, cursor } });
        if (error || data?.error) {
          let message = data?.error;
          if (!message && error?.context?.json) { try { message = (await error.context.json()).error; } catch {} }
          throw new Error(message || 'Granola sync is unavailable. You can paste action items below.');
        }
        if (state.user?.id !== startedFor || account !== startedFor || keyVersion !== requestVersion) return;
        if (Array.isArray(data.scannedMeetingIds)) {
          const scannedIds = new Set(data.scannedMeetingIds);
          const returnedIds = new Set((data.suggestions || []).map(item => `${item.meetingId}:${logic.normalize(item.text)}`));
          for (const item of suggestions) if (item.status === 'pending' && !item.taskId && !item.ownershipOverride && scannedIds.has(item.meetingId) && !returnedIds.has(item.id)) { item.status = 'excluded'; item.exclusionReason = 'source_changed'; }
        }
        total += ingest(data.suggestions ?? []); scanned += data.scanned ?? 0; failed += data.failed ?? 0;
        cursor = data.cursor;
      } while (cursor);
      syncState.lastSuccess = Date.now(); syncState.error = ''; syncState.scanned = scanned; syncMetadata();
      status.textContent = failed ? `${failed} notes couldn’t be read. Sync again to retry.` : '';
    } catch (error) { status.textContent = `${error.message}${total ? ` ${total} suggestions were saved.` : ''}`; }
    finally { busy = false; updateBadge(); renderSuggestions(); }
  }
  syncButton.addEventListener('click', () => syncMeetings(false));
  function maybeAutoSync() {
    if (busy || !state.user || !state.workspace) return;
    const checkingFor = account;
    keyReady.then(() => {
      if (account !== checkingFor || busy || !logic.syncDue({ enabled: autoSync.checked, ready: Boolean(apiKey && names.value.trim()), lastSuccess: syncState.lastSuccess, lastAttempt: syncState.lastAttempt })) return;
      syncMeetings(true);
    });
  }
  document.querySelector('#granolaImport').addEventListener('submit', (event) => {
    event.preventDefault(); identify();
    const text = document.querySelector('#granolaPaste').value;
    const title = document.querySelector('#granolaMeetingTitle').value.trim() || 'Pasted Granola action items';
    const source = logic.safeUrl(document.querySelector('#granolaMeetingUrl').value);
    // This field explicitly asks for the user's own action items, not a whole summary.
    const items = text.split(/\r?\n/).filter((line) => !/^\s*[-*]\s*\[[xX]\]/.test(line)).map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*(?:\[ \]\s*)?/, '').trim()).filter(Boolean);
    const added = ingest(items.map((text) => ({ text, meetingId: source || title, meetingTitle: title, sourceUrl: source })));
    status.textContent = '';
    document.querySelector('#granolaPaste').value = '';
  });
  names.addEventListener('change', () => { identify(); localStorage.setItem(`${storageKey()}:names`, names.value); maybeAutoSync(); });
  window.addEventListener('focus', () => { renderSuggestions(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) renderSuggestions(); });
  window.addEventListener('online', maybeAutoSync);
  setInterval(() => { identify(); maybeAutoSync(); updateBadge(); }, 60000);
  globalThis.GranolaInbox = { appendTab, render: renderSuggestions };
  renderSuggestions();
})();
