/* Standalone handbook: fictional practice only, no workspace connection. */
(() => {
  const statuses = TodoWorkflow.STATUSES;
  const keys = Object.keys(statuses);
  const meanings = {
    backlog: 'Captured, but not yet ready to start.',
    todo: 'Ready for the next action.',
    progress: 'You are actively working on it.',
    waiting: 'Paused for a response or dependency.',
    complete: 'Finished. The task row dims to get out of the way.',
  };
  let current = 'progress';
  let view = 'list';
  const row = document.querySelector('#demo-row');
  const dot = document.querySelector('#demo-dot');
  const menu = document.querySelector('#demo-status-menu');
  const board = document.querySelector('#demo-board');
  const feedback = document.querySelector('#demo-feedback');
  const makeDot = (key, className = 'reference-dot') => {
    const swatch = document.createElement('span');
    swatch.className = className;
    swatch.style.background = statuses[key].color;
    swatch.setAttribute('aria-hidden', 'true');
    return swatch;
  };
  function closeMenu(returnFocus = false) {
    menu.hidden = true;
    row.classList.remove('is-open');
    dot.setAttribute('aria-expanded', 'false');
    if (returnFocus) dot.focus({ preventScroll: true });
  }
  function setStatus(key, focusCard = false) {
    current = key;
    closeMenu();
    row.classList.toggle('is-complete', key === 'complete');
    dot.style.background = statuses[key].color;
    dot.setAttribute('aria-label', `${statuses[key].label}. Change practice task status`);
    menu.querySelectorAll('button').forEach(button => button.setAttribute('aria-checked', String(button.dataset.status === key)));
    feedback.textContent = `${statuses[key].label} · ${meanings[key]}`;
    renderBoard();
    if (focusCard) board.querySelector('.demo-card').focus({ preventScroll: true });
  }
  for (const key of keys) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.status = key;
    button.setAttribute('role', 'menuitemradio');
    button.setAttribute('aria-label', statuses[key].label);
    button.setAttribute('aria-checked', String(key === current));
    button.append(makeDot(key, 'swatch'));
    button.addEventListener('click', () => { setStatus(key); dot.focus({ preventScroll: true }); });
    menu.append(button);
    const item = document.createElement('div');
    const heading = document.createElement('h3');
    heading.append(makeDot(key), document.createTextNode(statuses[key].label));
    const description = document.createElement('p');
    description.textContent = meanings[key];
    item.append(heading, description);
    document.querySelector('#status-reference').append(item);
  }
  dot.addEventListener('click', () => {
    if (!menu.hidden) return closeMenu();
    menu.hidden = false;
    row.classList.add('is-open');
    dot.setAttribute('aria-expanded', 'true');
    menu.querySelector(`[data-status="${current}"]`).focus({ preventScroll: true });
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); }
    else if (event.key === 'Tab') closeMenu(true);
    else if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const index = keys.indexOf(document.activeElement.dataset.status);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? keys.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + keys.length) % keys.length;
      menu.children[next].focus();
    }
  });
  document.addEventListener('pointerdown', event => { if (!row.contains(event.target)) closeMenu(); });
  function renderBoard() {
    board.replaceChildren();
    for (const key of keys) {
      const column = document.createElement('section');
      column.className = 'demo-column';
      column.dataset.status = key;
      column.setAttribute('aria-label', statuses[key].label);
      const heading = document.createElement('h4');
      heading.append(makeDot(key), document.createTextNode(statuses[key].label));
      column.append(heading);
      column.addEventListener('dragover', event => {
        if (!event.dataTransfer.types.includes('application/x-todo-practice')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        column.classList.add('is-drop-target');
      });
      column.addEventListener('dragleave', event => { if (!column.contains(event.relatedTarget)) column.classList.remove('is-drop-target'); });
      column.addEventListener('drop', event => {
        if (event.dataTransfer.getData('application/x-todo-practice') !== 'sample') return;
        event.preventDefault();
        setStatus(key, true);
      });
      if (key === current) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = `demo-card${key === 'complete' ? ' is-complete' : ''}`;
        card.draggable = true;
        card.setAttribute('aria-label', `EA: Compare hotel options. ${statuses[key].label}. Alt plus left or right arrow changes status.`);
        card.innerHTML = '<sup>EA</sup>Compare hotel options';
        card.addEventListener('dragstart', event => {
          event.dataTransfer.setData('application/x-todo-practice', 'sample');
          event.dataTransfer.effectAllowed = 'move';
        });
        card.addEventListener('dragend', () => board.querySelectorAll('.is-drop-target').forEach(target => target.classList.remove('is-drop-target')));
        card.addEventListener('keydown', event => {
          if (!event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
          event.preventDefault();
          const next = Math.max(0, Math.min(keys.length - 1, keys.indexOf(current) + (event.key === 'ArrowRight' ? 1 : -1)));
          setStatus(keys[next], true);
        });
        column.append(card);
      }
      board.append(column);
    }
  }
  document.querySelectorAll('[data-demo-view]').forEach(button => button.addEventListener('click', () => {
    view = button.dataset.demoView;
    closeMenu();
    document.querySelector('#demo-list').hidden = view !== 'list';
    board.hidden = view !== 'board';
    document.querySelectorAll('[data-demo-view]').forEach(choice => choice.setAttribute('aria-pressed', String(choice.dataset.demoView === view)));
    document.querySelector('#demo-instruction').textContent = view === 'board'
      ? 'Drag the sample card to another column. With the card focused, Alt + left/right arrow works too. On a small screen, scroll the board sideways or switch to List.'
      : 'The title slides aside to make room for the choices. Escape or a click outside closes them.';
  }));
  document.querySelectorAll('[data-scenario]').forEach(button => button.addEventListener('click', () => {
    document.querySelectorAll('[data-scenario]').forEach(choice => choice.setAttribute('aria-pressed', String(choice === button)));
    document.querySelectorAll('[data-answer]').forEach(answer => { answer.hidden = answer.dataset.answer !== button.dataset.scenario; });
  }));
  const checks = [...document.querySelectorAll('[data-check]')];
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('todo-ea-guide-progress-v1')) || {}; } catch { /* Storage is optional. */ }
  function updateChecklist() {
    document.querySelector('#checklist-progress').textContent = `${checks.filter(check => check.checked).length} of ${checks.length} checked`;
  }
  checks.forEach(check => {
    check.checked = saved[check.dataset.check] === true;
    check.addEventListener('change', () => {
      updateChecklist();
      try { localStorage.setItem('todo-ea-guide-progress-v1', JSON.stringify(Object.fromEntries(checks.map(item => [item.dataset.check, item.checked])))); } catch { /* Still usable without storage. */ }
    });
  });
  let printState;
  window.addEventListener('beforeprint', () => {
    if (printState) return;
    printState = [...document.querySelectorAll('details')].map(detail => [detail, detail.open]);
    printState.forEach(([detail]) => { detail.open = true; });
  });
  window.addEventListener('afterprint', () => {
    printState?.forEach(([detail, open]) => { detail.open = open; });
    printState = undefined;
  });
  document.querySelector('#print-guide').addEventListener('click', () => window.print());
  updateChecklist();
  setStatus(current);
})();
