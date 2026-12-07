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
      if (common >= 2 && (score >= 0.55 || (common >= 3 && common / Math.min(left.size, right.size) >= 0.9)) && (!best || score > best.score)) best = { task, exact: false, score };
    }
    return best;
  }
  function safeUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && ['notes.granola.ai', 'app.granola.ai', 'granola.ai'].includes(url.hostname) ? url.href : '';
    } catch { return ''; }
  }
  // Treat assignment labels as ownership; a recipient mentioned in an action is not its owner.
  function actionOwnership(text, aliases, details = '', participants = []) {
    const names = aliases.map(normalize).filter(Boolean);
    if (!names.length) return 'unspecified';
    const known = new Set([...names, ...participants.filter(x => typeof x === 'string').flatMap(name => [normalize(name), normalize(name).split(' ')[0]])]);
    const context = /^(?:today|tomorrow|yesterday|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|optional|tentative|draft|confirmed|tbd|asap|next|this|week|month|phase|version|q[1-4])\b/i;
    const verbs = /^(?:send|share|review|prepare|schedule|confirm|follow|ask|check|update|draft|create|add|book|email|write|reach|provide|coordinate|discuss|collect|organize|finish|set|build|request|compile|chase|contact|identify|input|pull|brief|align|kick|give|meet|loop|hit)\b/i;
    function label(value, explicit = false) {
      value = value.replace(/^(?:owners?|assigned to|assignees?|responsible)\s*:?\s*/i, '').trim();
      const group = value.split(/\s*(?:,|\/|&|\band\b|\+)\s*/i).filter(Boolean);
      if (!group.length) return null;
      if (group.some(name => names.includes(normalize(name)))) return 'mine';
      if (group.every(name => known.has(normalize(name)) || (explicit || (!context.test(name) && !verbs.test(name) && /^[\p{Lu}][\p{L}’'.-]*(?:\s+[\p{Lu}][\p{L}’'.-]*){0,3}$/u.test(name))))) return 'other';
      return null;
    }
    text = String(text).replace(/\*\*/g, '').trim();
    const suffix = /\(([^()]+)\)\s*$/.exec(text) || /\[([^\]]+)\]\s*$/.exec(text);
    if (suffix) { const owner = label(suffix[1]); if (owner) return owner; }
    const prefix = /^([^:]{1,70}):\s*\S/.exec(text);
    if (prefix) { const owner = label(prefix[1]); if (owner) return owner; }
    const subject = /^(.+?)\s+(?:will|to|should|needs to|is going to)\s+\S/i.exec(text);
    if (subject && !verbs.test(subject[1])) { const owner = label(subject[1]); if (owner) return owner; }
    const tail = /\s+[—–-]\s+([^—–]+)$/.exec(text);
    if (tail) { const owner = label(tail[1]); if (owner) return owner; }
    for (const name of known) {
      if (!name) continue;
      const normalized = normalize(text);
      if (normalized.startsWith(name + ' ') && verbs.test(normalized.slice(name.length + 1))) return names.includes(name) ? 'mine' : 'other';
    }
    const detailLabel = /(?:^|\n)\s*(?:owners?|assigned to|assignees?|responsible)\s*:\s*([^\n.]+)/i.exec(details);
    if (detailLabel) return label(detailLabel[1], true) || 'unspecified';
    return 'unspecified';
  }
  function extractActions(markdown, aliases, participants = []) {
    const names = aliases.map(normalize).filter(Boolean);
    if (!names.length) return [];
    const owns = value => names.includes(normalize(value));
    const actionHeading = /^(?:next steps?|action items?|actions|follow[ -]?ups?|to[ -]?dos?|todos)\s*:?$/i;
    const actions = [];
    let ownerSection = false, ownerDepth = 0, actionSection = false, actionDepth = 0;
    let blockedOwner = false, blockedDepth = 0, current = null, currentIndent = 0;
    function add(text, evidence, ownership, indent) {
      if (text.length < 4 || text.length > 500) { current = null; return; }
      current = actions.find(item => normalize(item.text) === normalize(text));
      if (!current) { current = { text, evidence, ownership, details: '' }; actions.push(current); }
      currentIndent = indent;
    }
    for (const original of String(markdown).split(/\r?\n/)) {
      const clean = original.replace(/\*\*/g, ''), line = clean.trim();
      const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
      if (heading || actionHeading.test(line)) {
        const depth = heading ? heading[1].length : 1;
        const value = heading ? heading[2] : line;
        if (depth <= ownerDepth) ownerSection = false;
        if (depth <= actionDepth) actionSection = false;
        if (depth <= blockedDepth) blockedOwner = false;
        const owner = value.replace(/(?:'s|’s)?\s*(?:action items|actions|next steps|to dos|todos)\s*:?$/i, '').replace(/:$/, '').trim();
        if (owns(owner)) { ownerSection = true; ownerDepth = depth; blockedOwner = false; }
        else if (actionHeading.test(value)) { actionSection = true; actionDepth = depth; }
        else if (participants.some(name => normalize(name) === normalize(owner) || normalize(name).split(' ')[0] === normalize(owner)) || /\b(?:action items|actions|next steps|to dos|todos)\s*:?$/i.test(value)) { blockedOwner = true; blockedDepth = depth; }
        current = null; continue;
      }
      const owner = /^(?:[-*]\s+)?([^:]{1,70}):\s*$/.exec(line);
      if (owner) {
        ownerSection = owns(owner[1]); ownerDepth = 6;
        blockedOwner = !ownerSection; blockedDepth = 6; current = null; continue;
      }
      const bullet = /^(\s*)(?:[-*•]|\d+[.)])\s+(?:\[([ xX])\]\s*)?(.+)$/.exec(clean);
      if (!bullet) {
        if (line && current && /^\s+/.test(original)) current.details += `${current.details ? '\n' : ''}${line}`;
        continue;
      }
      const indent = bullet[1].replace(/\t/g, '    ').length;
      if (bullet[2]?.toLowerCase() === 'x') { current = null; continue; }
      let text = bullet[3].trim();
      const assigned = /^([^:]{1,70}):\s*(.+)$/.exec(text);
      const willMatch = /^(.+?)\s+(?:will|to)\s+(.+)$/i.exec(text);
      const will = willMatch && !/^(?:send|share|review|prepare|schedule|confirm|follow|ask|check|update|draft|create|add|book|email|write|reach|provide|coordinate|discuss)\b/i.test(willMatch[1]) ? willMatch : null;
      const assignedMine = assigned && actionOwnership(`${assigned[1]}: action`, aliases, '', participants) === 'mine';
      const willMine = will && actionOwnership(`${will[1]}: action`, aliases, '', participants) === 'mine';
      const explicit = Boolean(assignedMine || willMine);
      if (!explicit && current && indent > currentIndent) {
        current.details += `${current.details ? '\n' : ''}${text}`; continue;
      }
      if (assigned) { if (!assignedMine) { current = null; continue; } text = assigned[2]; }
      else if (will) { if (!willMine) { current = null; continue; } text = will[2]; }
      else if ((!ownerSection && !actionSection) || blockedOwner || /^(?:I|we|you|they)\b/i.test(text)) { current = null; continue; }
      add(text, line, explicit || ownerSection ? 'named' : 'unspecified', indent);
    }
    return actions.filter(action => {
      const ownership = actionOwnership(action.text, aliases, action.details, participants);
      if (ownership === 'other') return false;
      if (ownership === 'mine') action.ownership = 'named';
      return true;
    });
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
  const api = { normalize, matchTask, extractActions, actionOwnership, safeUrl, guessCategory, syncDue, SYNC_INTERVAL };
  root.GranolaSuggestions = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
