// Shared by the app, the authenticated Granola proxy, and regression checks.
(function (root) {
  const normalize = (text) => String(text).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const stop = new Set('a an the to for of on in and with my our please by from at is be it this that'.split(' '));
  function words(text) {
    return new Set(normalize(text).split(' ').filter((word) => word && !stop.has(word)).map((word) => word.replace(/(ing|ed|s)$/, '')));
  }
  function matchTask(text, tasks) {
    const exact = tasks.find((task) => normalize(task.text) === normalize(text));
    if (exact) return { task: exact, exact: true, score: 1 };
    const left = words(text);
    let best = null;
    for (const task of tasks) {
      const right = words(task.text);
      const common = [...left].filter((word) => right.has(word)).length;
      const score = common / Math.max(left.size, right.size, 1);
      if (common >= 2 && score >= 0.55 && (!best || score > best.score)) best = { task, exact: false, score };
    }
    return best;
  }
  function safeUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && ['notes.granola.ai', 'app.granola.ai', 'granola.ai'].includes(url.hostname) ? url.href : '';
    } catch { return ''; }
  }
  function extractActions(markdown, aliases) {
    // Conservative extraction: only explicitly named owners, never first-person inference.
    const names = aliases.map(normalize).filter(Boolean);
    if (!names.length) return [];
    const owns = (value) => names.some((name) => normalize(value) === name);
    const actions = [];
    let ownerSection = false;
    let sectionDepth = 0;
    for (const original of String(markdown).split(/\r?\n/)) {
      const line = original.replace(/\*\*/g, '').trim();
      const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
      if (heading) {
        if (heading[1].length <= sectionDepth) ownerSection = false;
        const label = heading[2].replace(/(?:'s|’s)?\s*(?:action items|actions|next steps|to dos|todos)\s*:?$/i, '').replace(/:$/, '').trim();
        if (owns(label)) { ownerSection = true; sectionDepth = heading[1].length; }
        continue;
      }
      const owner = /^(?:[-*]\s+)?([^:]{1,70}):\s*$/.exec(line);
      if (owner) { ownerSection = owns(owner[1]); sectionDepth = 6; continue; }
      const bullet = /^\s*(?:[-*•]|\d+[.)])\s+(?:\[([ xX])\]\s*)?(.+)$/.exec(original.replace(/\*\*/g, ''));
      if (!bullet || bullet[1]?.toLowerCase() === 'x') continue;
      let text = bullet[2].trim();
      const assigned = /^([^:]{1,70}):\s*(.+)$/.exec(text);
      const will = /^(.+?)\s+(?:will|to)\s+(.+)$/i.exec(text);
      if (assigned && owns(assigned[1])) text = assigned[2];
      else if (will && owns(will[1])) text = will[2];
      else if (!ownerSection || assigned) continue;
      if (text.length >= 4 && text.length <= 500 && !actions.some((item) => normalize(item.text) === normalize(text))) actions.push({ text, evidence: line });
    }
    return actions;
  }
  function guessCategory(item, categories, tasks = []) {
    const active = categories.filter(category => !category.archived);
    if (!active.length) return '';
    const context = normalize(`${item.meetingTitle || ''} ${item.text || ''}`);
    const contextWords = words(context);
    const personal = /\b(dentist|doctor|appointment|passport|vacation|hotel|flight|birthday|insurance|taxes)\b/;
    const cooking = /\b(recipe|cook|cooking|dinner|ingredients|meal)\b/;
    return active.map((category, order) => {
      const name = normalize(category.label);
      let score = name && ` ${context} `.includes(` ${name} `) ? 12 : 0;
      if (name === 'personal' && personal.test(context)) score += 7;
      if (name === 'cooking' && cooking.test(context)) score += 7;
      const examples = tasks.filter(task => task.category === category.id);
      let similarity = 0;
      for (const task of examples) {
        const sample = words(task.text);
        const common = [...sample].filter(word => contextWords.has(word)).length;
        if (common >= 2) similarity = Math.max(similarity, 6 * common / Math.max(sample.size, 1));
      }
      score += similarity;
      return { id: category.id, score, examples: examples.length, order };
    }).sort((a, b) => b.score - a.score || b.examples - a.examples || a.order - b.order)[0].id;
  }
  const SYNC_INTERVAL = 60 * 60 * 1000;
  const SYNC_RETRY = 15 * 60 * 1000;
  function syncDue({ enabled, ready, lastSuccess = 0, lastAttempt = 0, now = Date.now() }) {
    return Boolean(enabled && ready && now - lastSuccess >= SYNC_INTERVAL && now - lastAttempt >= SYNC_RETRY);
  }
  const api = { normalize, matchTask, extractActions, safeUrl, guessCategory, syncDue, SYNC_INTERVAL };
  root.GranolaSuggestions = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
