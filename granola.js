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
  const api = { normalize, matchTask, extractActions, safeUrl };
  root.GranolaSuggestions = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
