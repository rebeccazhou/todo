// Granola suggestions stay separate from tasks until explicitly accepted.
(function () {
  const logic = globalThis.GranolaSuggestions;
  let apiKey = '';
  let busy = false;
  let suggestions = [];
  let account = null;
  const dialog = document.querySelector('#suggestionsDialog');
  const list = document.querySelector('#suggestionsList');
  const status = document.querySelector('#suggestionsStatus');
  const count = document.querySelector('#suggestionsCount');
  const names = document.querySelector('#granolaNames');
  const syncButton = document.querySelector('#granolaSync');
  const keyInput = document.querySelector('#granolaKey');
  const ownTasks = () => state.tasks.filter((task) => !task.owner_id || task.owner_id === state.user?.id);
  const storageKey = () => `granola-suggestions-v1:${account}`;
  const storage = () => localStorage.setItem(storageKey(), JSON.stringify(suggestions));
  const label = (tag, text, className) => { const node = document.createElement(tag); node.textContent = text; if (className) node.className = className; return node; };
  function identify() {
    const user = state.user?.id ?? 'local';
    if (user === account) return;
    account = user;
    apiKey = '';
    keyInput.value = '';
    try { suggestions = JSON.parse(localStorage.getItem(storageKey())) ?? []; } catch { suggestions = []; }
    names.value = localStorage.getItem(`${storageKey()}:names`) ?? '';
  }
  function renderSuggestions() {
    identify();
    const pending = suggestions.filter((item) => item.status === 'pending');
    count.textContent = pending.length ? ` ${pending.length}` : '';
    list.replaceChildren();
    if (!pending.length) list.append(label('p', 'No suggestions to review. Sync Granola or paste your action items below.', 'suggestions-empty'));
    for (const item of pending) {
      const card = document.createElement('article');
      card.className = 'suggestion-card';
      const title = document.createElement('textarea');
      title.className = 'suggestion-text'; title.rows = 2; title.value = item.text; title.setAttribute('aria-label', 'Suggested todo');
      title.addEventListener('change', () => { if (title.value.trim()) item.text = title.value.trim(); storage(); renderSuggestions(); });
      card.append(title);
      const source = logic.safeUrl(item.sourceUrl);
      const attribution = label(source ? 'a' : 'span', item.meetingTitle || 'Granola action items', 'suggestion-source');
      if (source) { attribution.href = source; attribution.target = '_blank'; attribution.rel = 'noopener noreferrer'; }
      card.append(attribution);
      if (item.evidence) card.append(label('p', item.evidence, 'suggestion-evidence'));
      const match = logic.matchTask(item.text, ownTasks());
      if (match) card.append(label('p', `${match.exact ? 'Already' : 'Possibly'} ${match.task.completed ? 'completed' : 'on your list'}: ${match.task.text}`, 'suggestion-match'));
      const duplicateSuggestion = suggestions.find((other) => other.id !== item.id && other.status === 'pending' && logic.normalize(other.text) === logic.normalize(item.text) && suggestions.indexOf(other) < suggestions.indexOf(item));
      if (duplicateSuggestion) card.append(label('p', 'This action is also suggested by another meeting.', 'suggestion-match'));
      const controls = document.createElement('div'); controls.className = 'suggestion-controls';
      const category = document.createElement('select'); category.setAttribute('aria-label', 'Todo category');
      const activeCategories = state.categories.filter((category) => !category.archived);
      for (const entry of activeCategories) { const option = document.createElement('option'); option.value = entry.id; option.textContent = entry.label; category.append(option); }
      category.value = [item.category, state.view, activeCategories[0]?.id].find((id) => activeCategories.some((entry) => entry.id === id)) ?? '';
      const period = document.createElement('select'); period.setAttribute('aria-label', 'Todo timing');
      for (const [value, text] of [['week', 'This week'], ['future', 'Later']]) { const option = document.createElement('option'); option.value = value; option.textContent = text; period.append(option); }
      const add = label('button', match?.exact || duplicateSuggestion ? 'Already tracked' : match ? 'Add as separate task' : 'Add todo'); add.type = 'button'; add.disabled = Boolean(match?.exact || duplicateSuggestion || !category.value);
      add.addEventListener('click', () => {
        const text = title.value.trim();
        if (!text || !category.value || logic.matchTask(text, ownTasks())?.exact || item.status !== 'pending') { renderSuggestions(); return; }
        // Recheck the current task list at acceptance, not just when notes were imported.
        const task = createTask(text, category.value, period.value);
        if ('owner_id' in task) { task.owner_id = state.user.id; task.visibility = 'private'; task.approval = 'accepted'; task.supporting_links = source ? [{ label: item.meetingTitle || 'Granola note', url: source }] : []; task.notes = `From Granola: ${item.meetingTitle}`; }
        state.tasks.push(task);
        saveTasks();
        item.status = 'accepted'; storage(); render(); renderSuggestions();
      });
      const dismiss = label('button', 'Dismiss'); dismiss.type = 'button';
      dismiss.addEventListener('click', () => { item.status = 'dismissed'; storage(); renderSuggestions(); });
      controls.append(category, period, add, dismiss); card.append(controls); list.append(card);
    }
  }
  function ingest(items) {
    let added = 0;
    for (const item of items) {
      if (!item.text?.trim()) continue;
      const id = `${item.meetingId || 'pasted'}:${logic.normalize(item.text)}`;
      if (suggestions.some((existing) => existing.id === id)) continue;
      suggestions.push({ ...item, id, originalText: item.text, status: 'pending' }); added++;
    }
    storage(); renderSuggestions(); return added;
  }
  document.querySelector('#suggestionsToggle').addEventListener('click', () => { renderSuggestions(); dialog.showModal(); });
  document.querySelector('#suggestionsClose').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  syncButton.addEventListener('click', async () => {
    if (busy) return;
    identify();
    apiKey = keyInput.value.trim() || apiKey;
    keyInput.value = '';
    const aliases = names.value.split(',').map((name) => name.trim()).filter(Boolean);
    if (!apiKey || !aliases.length) { status.textContent = 'Enter your Granola API key and your name in meeting notes.'; return; }
    localStorage.setItem(`${storageKey()}:names`, names.value);
    busy = true; syncButton.disabled = true; status.textContent = 'Checking the last 14 days of meeting notes…';
    const startedFor = account;
    let cursor = null, total = 0, failed = 0, scanned = 0;
    try {
      do {
        const { data, error } = await supabaseClient.functions.invoke('granola-suggestions', { body: { apiKey, aliases, cursor } });
        if (error || data?.error) {
          let message = data?.error;
          if (!message && error?.context?.json) { try { message = (await error.context.json()).error; } catch {} }
          throw new Error(message || 'Granola sync is unavailable. You can paste action items below.');
        }
        if (state.user?.id !== startedFor) throw new Error('Your account changed. Please reopen suggestions.');
        total += ingest(data.suggestions ?? []); scanned += data.scanned ?? 0; failed += data.failed ?? 0;
        cursor = data.cursor;
        status.textContent = `Checked ${scanned} meeting${scanned === 1 ? '' : 's'} · ${total} new suggestion${total === 1 ? '' : 's'}…`;
      } while (cursor);
      status.textContent = `Checked ${scanned} meeting${scanned === 1 ? '' : 's'} · ${total} new suggestion${total === 1 ? '' : 's'}.${failed ? ` ${failed} notes could not be read; sync again to retry.` : ''} Only explicitly assigned actions are included; review notes for anything missing.`;
    } catch (error) { status.textContent = `${error.message}${total ? ` ${total} suggestions were saved.` : ''}`; }
    finally { busy = false; syncButton.disabled = false; renderSuggestions(); }
  });
  document.querySelector('#granolaImport').addEventListener('submit', (event) => {
    event.preventDefault(); identify();
    const text = document.querySelector('#granolaPaste').value;
    const title = document.querySelector('#granolaMeetingTitle').value.trim() || 'Pasted Granola action items';
    const source = logic.safeUrl(document.querySelector('#granolaMeetingUrl').value);
    // This field explicitly asks for the user's own action items, not a whole summary.
    const items = text.split(/\r?\n/).filter((line) => !/^\s*[-*]\s*\[[xX]\]/.test(line)).map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*(?:\[ \]\s*)?/, '').trim()).filter(Boolean);
    const added = ingest(items.map((text) => ({ text, meetingId: source || title, meetingTitle: title, sourceUrl: source })));
    status.textContent = `${added} new suggestions. Existing tasks and completed tasks are checked before adding.`;
    document.querySelector('#granolaPaste').value = '';
  });
  window.addEventListener('focus', () => { if (dialog.open) renderSuggestions(); });
  // Keep the badge and duplicate hints in step with task edits and remote sync.
  new MutationObserver(() => renderSuggestions()).observe(elements.content, { childList: true });
  renderSuggestions();
})();
