const test = require('node:test');
const assert = require('node:assert/strict');
const { matchTask, extractActions, safeUrl } = require('../granola.js');
const { guessCategory, syncDue } = require('../granola.js');

test('category guesses use meeting context and similar tasks, ignoring archived categories', () => {
  const categories = [{ id: 'work', label: 'Soft Services' }, { id: 'server', label: 'Server' }, { id: 'personal', label: 'Personal' }, { id: 'old', label: 'Hiring', archived: true }];
  assert.equal(guessCategory({ text: 'Send the launch deck', meetingTitle: 'Soft Services creative review' }, categories), 'work');
  assert.equal(guessCategory({ text: 'Book the dentist appointment' }, categories), 'personal');
  assert.equal(guessCategory({ text: 'Update deployment logs' }, categories, [{ text: 'Review deployment logs', category: 'server' }]), 'server');
  assert.notEqual(guessCategory({ text: 'Hiring follow-up' }, categories), 'old');
  assert.equal(guessCategory({ text: 'Follow up' }, categories, [{ text: 'Other action', category: 'work' }]), 'work');
});

test('hourly sync waits for the interval, retries errors conservatively, and requires a connection', () => {
  const now = 10 * 3600000;
  assert.equal(syncDue({ enabled: true, ready: true, now }), true);
  assert.equal(syncDue({ enabled: true, ready: true, lastSuccess: now - 3599999, now }), false);
  assert.equal(syncDue({ enabled: true, ready: true, lastSuccess: now - 3600000, now }), true);
  assert.equal(syncDue({ enabled: true, ready: true, lastAttempt: now - 899999, now }), false);
  assert.equal(syncDue({ enabled: true, ready: true, lastAttempt: now - 900000, now }), true);
  assert.equal(syncDue({ enabled: false, ready: true, now }), false);
  assert.equal(syncDue({ enabled: true, ready: false, now }), false);
});

test('checks exact duplicates across categories, later and completion archives', () => {
  const tasks = [{ id: 'later', text: 'Send Q4 deck to Maya!', category: 'other', period: 'future', completed: true }];
  assert.equal(matchTask('send q4 deck to maya', tasks).task.id, 'later');
  assert.equal(matchTask('send q4 deck to maya', tasks).exact, true);
});
test('flags reworded tasks for review without suppressing distinct actions', () => {
  const tasks = [{ text: 'Send launch deck to Maya' }];
  assert.equal(matchTask('Send Maya the launch deck by Friday', tasks).exact, false);
  assert.equal(matchTask('Review hiring plan', tasks), null);
});
test('extracts explicit ownership, ignores others and completed checkboxes', () => {
  const notes = '# Summary\n- We should revisit budgets\n## Action items\n- **Rebecca:** Send budget to Maya\n- Jordan: Review legal agreement\n- [x] Rebecca: Already sent the deck\n- Rebecca will update launch plan\n';
  assert.deepEqual(extractActions(notes, ['Rebecca']).map(x => x.text), ['Send budget to Maya', 'update launch plan']);
});
test('owner headings end at the next peer heading', () => {
  const notes = '## Rebecca’s action items\n- Send launch deck\n## Jordan\n- Review legal\n## Decisions\n- Defer hiring';
  assert.deepEqual(extractActions(notes, ['Rebecca']).map(x => x.text), ['Send launch deck']);
});
test('first person and unassigned actions never imply ownership', () => {
  assert.deepEqual(extractActions('## Next steps\n- I will review the deck\n- Send forecast\n', ['Rebecca']), []);
  assert.deepEqual(extractActions('- Rebecca: review deck', []), []);
});
test('only official HTTPS Granola note URLs can become links', () => {
  assert.equal(safeUrl('javascript:alert(1)'), '');
  assert.equal(safeUrl('https://notes.granola.ai.evil.test/d/123'), '');
  assert.equal(safeUrl('https://notes.granola.ai/d/123'), 'https://notes.granola.ai/d/123');
});

test('sync endpoint validates identity and returns attributed actions with pagination', async () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const { stripTypeScriptTypes } = require('node:module');
  let handler;
  const calls = [];
  const context = {
    Response, URL, AbortSignal, GranolaSuggestions: require('../granola.js'),
    setTimeout: (callback) => { callback(); },
    Deno: { env: { get: () => 'test-config' }, serve: (callback) => { handler = callback; } },
    createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'user-a' } }, error: null }) } }),
    fetch: async (url, options) => {
      calls.push({ url: String(url), auth: options.headers.Authorization });
      if (String(url).includes('/notes?')) return Response.json({ notes: [{ id: 'not_example' }], hasMore: true, cursor: 'next-page' });
      return Response.json({ id: 'not_example', title: 'Planning', summary_markdown: '- Rebecca: Send the plan\n- Maya: Update budget', web_url: 'https://notes.granola.ai/d/test', created_at: '2026-12-01T12:00:00Z' });
    },
  };
  let source = fs.readFileSync('supabase/functions/granola-suggestions/index.ts', 'utf8').replace(/^import .*;\n/gm, '');
  vm.runInNewContext(stripTypeScriptTypes(source), context);
  const denied = await handler(new Request('https://test.invalid', { method: 'POST', body: '{}' }));
  assert.equal(denied.status, 401);
  assert.equal(calls.length, 0);
  const result = await handler(new Request('https://test.invalid', { method: 'POST', headers: { Authorization: 'Bearer fake-session' }, body: JSON.stringify({ apiKey: 'fake-granola-key', aliases: ['Rebecca'] }) }));
  const data = await result.json();
  assert.equal(result.status, 200);
  assert.equal(data.suggestions.length, 1);
  assert.equal(data.suggestions[0].text, 'Send the plan');
  assert.equal(data.suggestions[0].meetingId, 'not_example');
  assert.equal(data.cursor, 'next-page');
  assert.ok(calls.every(call => call.auth === 'Bearer fake-granola-key'));
  assert.equal(JSON.stringify(data).includes('fake-granola-key'), false);
});
