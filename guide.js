/* Standalone handbook: fictional practice only, no workspace connection. */
(() => {
  const statuses = TodoWorkflow.STATUSES;
  const keys = Object.keys(statuses);
  const meanings = {
    backlog: 'Gray (Backlog) means the task is recorded but not ready to start.',
    todo: 'Blue (To Do) means the task is ready to start.',
    progress: 'Yellow (In Progress) means you are actively working on the task.',
    waiting: 'Purple (Waiting) means the task is waiting for a response or another step to be completed.',
    complete: 'Green (Complete) means the task is finished.',
  };
  let current = 'progress';
  let view = 'list';
  let taskText = 'Compare hotel options', deleted = false, expanded = false, suppressClick = false;
  const row = document.querySelector('#demo-row');
  const dot = document.querySelector('#demo-dot');
  const menu = document.querySelector('#demo-status-menu');
  const board = document.querySelector('#demo-board');
  const feedback = document.querySelector('#demo-feedback');
  const details = document.querySelector('#demo-details');
  const restore = document.querySelector('#demo-restore');
  function sizeEditor(editor) {
    const context = document.createElement('canvas').getContext('2d');
    context.font = getComputedStyle(editor).font;
    editor.style.width = `${Math.ceil(Math.max(1, ...editor.value.split('\n').map(line => context.measureText(line).width))) + 6}px`;
    editor.style.height = 'auto'; editor.style.height = `${editor.scrollHeight + 2}px`;
  }
  function updateDetails() {
    details.hidden = !expanded || deleted;
    document.querySelectorAll('.demo-details-toggle').forEach(button => {
      button.setAttribute('aria-expanded', String(expanded));
      button.setAttribute('aria-label', `${expanded ? 'Close' : 'Open'} practice task details`);
    });
  }
  function updateVisibility() {
    document.querySelector('#demo-list').hidden = view !== 'list' || deleted;
    board.hidden = view !== 'board' || deleted;
    restore.hidden = !deleted;
    updateDetails();
  }
  function deleteExample() {
    deleted = true; expanded = false; closeMenu(); renderBoard(); updateVisibility();
    feedback.textContent = 'Example deleted.'; restore.focus({ preventScroll: true });
  }
  function bindEditor(editor) {
    editor.addEventListener('input', () => sizeEditor(editor));
    editor.addEventListener('change', () => {
      const value = editor.value.trim();
      if (!value) { deleteExample(); return; }
      taskText = value;
      document.querySelectorAll('.demo-title').forEach(title => { title.value = value; sizeEditor(title); });
    });
    editor.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); editor.blur(); }
      if (event.key === 'Escape') { event.preventDefault(); editor.value = taskText; sizeEditor(editor); editor.blur(); }
    });
    requestAnimationFrame(() => sizeEditor(editor));
  }
  function bindToggle(button) {
    button.addEventListener('click', () => { if (!suppressClick && !deleted) { expanded = !expanded; updateDetails(); } });
  }
  bindEditor(document.querySelector('#demo-title'));
  bindToggle(document.querySelector('.demo-details-toggle'));
  document.querySelector('#demo-delete').addEventListener('click', deleteExample);
  restore.addEventListener('click', () => {
    deleted = false; expanded = false; taskText = 'Compare hotel options';
    const editor = document.querySelector('#demo-title'); editor.value = taskText;
    setStatus('progress'); updateVisibility(); requestAnimationFrame(() => sizeEditor(editor));
  });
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
    feedback.textContent = `Practice task status: ${statuses[key].label}.`;
    renderBoard();
    if (focusCard) board.querySelector('.demo-card')?.focus({ preventScroll: true });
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
    const item = document.createElement('li');
    item.append(makeDot(key), document.createTextNode(meanings[key]));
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
    if (deleted) return;
    for (const key of keys) {
      const column = document.createElement('section');
      column.className = 'demo-column';
      column.dataset.status = key;
      column.setAttribute('aria-label', statuses[key].label);
      const heading = document.createElement('h4');
      heading.append(makeDot(key), document.createTextNode(statuses[key].label));
      column.append(heading);
      if (key === current) {
        const card = document.createElement('article');
        card.tabIndex = 0;
        card.className = `demo-card${key === 'complete' ? ' is-complete' : ''}`;
        card.draggable = false;
        card.setAttribute('aria-label', `EA: ${taskText}. ${statuses[key].label}. Alt plus left or right arrow changes status.`);
        const titleRow = document.createElement('div'); titleRow.className = 'demo-title-row';
        const owner = document.createElement('sup'); owner.textContent = 'EA';
        const editor = document.createElement('textarea'); editor.className = 'demo-title'; editor.rows = 1; editor.value = taskText; editor.setAttribute('aria-label', 'Practice task name'); bindEditor(editor);
        const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'demo-details-toggle'; bindToggle(toggle);
        titleRow.append(owner, editor, toggle); card.append(titleRow);
        card.addEventListener('click', event => {
          if (suppressClick || event.target.closest('textarea,button')) return;
          expanded = !expanded; updateDetails();
        });
        card.addEventListener('pointerdown', event => {
          if (event.button !== 0 || event.target.closest('textarea') || suppressClick) return;
          const x = event.clientX, y = event.clientY, pointer = event.pointerId;
          let dragging = false;
          const clearTargets = () => board.querySelectorAll('.is-drop-target').forEach(node => node.classList.remove('is-drop-target'));
          const move = event => {
            if (event.pointerId !== pointer) return;
            if (!dragging && Math.hypot(event.clientX - x, event.clientY - y) < 8) return;
            event.preventDefault(); dragging = true; card.classList.add('is-dragging'); clearTargets();
            document.elementsFromPoint(event.clientX, event.clientY).find(node => node.classList?.contains('demo-column') && board.contains(node))?.classList.add('is-drop-target');
          };
          const finish = event => {
            if (event.pointerId !== pointer) return;
            const target = event.type === 'pointerup' && dragging && document.elementsFromPoint(event.clientX, event.clientY).find(node => node.classList?.contains('demo-column') && board.contains(node));
            card.removeEventListener('pointermove', move); card.removeEventListener('pointerup', finish); card.removeEventListener('pointercancel', finish);
            card.releasePointerCapture?.(pointer); card.classList.remove('is-dragging'); clearTargets();
            if (dragging) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 80); }
            if (target) setStatus(target.dataset.status, true);
          };
          card.setPointerCapture?.(pointer); card.addEventListener('pointermove', move); card.addEventListener('pointerup', finish); card.addEventListener('pointercancel', finish);
        });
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
    updateDetails();
  }
  document.querySelectorAll('[data-demo-view]').forEach(button => button.addEventListener('click', () => {
    view = button.dataset.demoView;
    closeMenu();
    updateVisibility();
    requestAnimationFrame(() => document.querySelectorAll('.demo-title').forEach(sizeEditor));
    document.querySelectorAll('[data-demo-view]').forEach(choice => choice.setAttribute('aria-pressed', String(choice.dataset.demoView === view)));
    document.querySelector('#demo-instruction').textContent = view === 'board'
      ? 'Drag from the card’s empty space or padding into another column. Click its text to edit, or click beside the text to open details. With the card focused, Alt + left/right arrow changes status.'
      : 'Click the text to edit it, the blank space to its right to open details, or the dot to choose a status.';
  }));
  document.querySelector('#print-guide').addEventListener('click', () => window.print());
  setStatus(current);
})();
