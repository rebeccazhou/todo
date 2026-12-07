/* Shared, side-effect-free workflow helpers for the web app and Mac wrapper. */
(function (root) {
  const STATUSES = {
    backlog: { label: 'Backlog', color: '#B8B8B8' },
    todo: { label: 'To Do', color: '#6AC6DF' },
    progress: { label: 'In Progress', color: '#DFDF6A' },
    waiting: { label: 'Waiting', color: '#C26ADF' },
    complete: { label: 'Complete', color: '#6ADF7C' },
  };
  function mondayStart(now) {
    const date = new Date(now);
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() - (date.getDay() + 6) % 7);
    return date;
  }
  function weekKey(now, timeZone) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(now)).map(p => [p.type, p.value]));
    const date = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
    date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    return date.toISOString().slice(0, 10);
  }
  function sort(tasks, by = 'manual', descending = false) {
    const direction = descending ? -1 : 1;
    const statuses = Object.keys(STATUSES);
    return [...tasks].sort((a, b) => {
      let value = 0;
      if (by === 'due') {
        // Unscheduled deadlines remain last in either direction.
        if (!a.due_date !== !b.due_date) return a.due_date ? -1 : 1;
        value = (a.due_date || '').localeCompare(b.due_date || '');
      } else if (by === 'name') value = a.text.localeCompare(b.text, undefined, { sensitivity: 'base' });
      else if (by === 'status') value = statuses.indexOf(a.status) - statuses.indexOf(b.status);
      else if (by === 'created') value = a.createdAt.localeCompare(b.createdAt);
      else if (by === 'updated') value = (a.updated_at || a.createdAt).localeCompare(b.updated_at || b.createdAt);
      else return a.sortOrder - b.sortOrder;
      return value * direction || a.sortOrder - b.sortOrder;
    });
  }
  // Keep completions for fourteen days unless explicitly archived sooner.
  function isCompletionArchived(task, now = Date.now()) {
    if (!task.completed) return false;
    if (task.archived_at || task.archivedAt) return true;
    const completed = Date.parse(task.completedAt ?? task.completed_at ?? '');
    // Older imported completions without a timestamp already belong in history.
    return !Number.isFinite(completed) || new Date(now).getTime() - completed >= 14 * 24 * 60 * 60 * 1000;
  }
  function safeURL(value, slackOnly = false) {
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol)) return null;
      if (slackOnly && !(url.protocol === 'https:' && /^[a-z0-9-]+\.slack\.com$/i.test(url.hostname) && /^\/archives\/[A-Z0-9]+\/p[0-9]+$/.test(url.pathname))) return null;
      return url.href;
    } catch { return null; }
  }
  function linkSource(value) {
    const safe = safeURL(value);
    if (!safe) return 'Link';
    const url = new URL(safe);
    const host = url.hostname.toLowerCase();
    const domain = name => host === name || host.endsWith(`.${name}`);
    if (domain('granola.ai')) return 'Granola';
    if (domain('slack.com')) return 'Slack';
    if (host === 'docs.google.com') {
      if (url.pathname.startsWith('/spreadsheets/')) return 'Sheet';
      if (url.pathname.startsWith('/presentation/')) return 'Slides';
      if (url.pathname.startsWith('/forms/')) return 'Form';
      return 'Doc';
    }
    if (host === 'drive.google.com') return 'Drive';
    if (domain('notion.so') || domain('notion.site')) return 'Notion';
    if (domain('figma.com')) return 'Figma';
    if (/\.pdf$/i.test(url.pathname)) return 'PDF';
    if (/\.docx?$/i.test(url.pathname)) return 'Doc';
    return host.replace(/^www\./, '');
  }
  const api = { STATUSES, sort, mondayStart, weekKey, safeURL, isCompletionArchived, linkSource };
  if (typeof module !== 'undefined') module.exports = api;
  else root.TodoWorkflow = api;
})(globalThis);
