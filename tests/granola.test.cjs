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
test('unassigned next steps are offered for review without inferring first-person ownership', () => {
  const actions = extractActions('## Next steps\n- I will review the deck\n- Send forecast\n', ['Rebecca']);
  assert.deepEqual(actions.map(x => x.text), ['Send forecast']);
  assert.equal(actions[0].ownership, 'unspecified');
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
      return Response.json({ id: 'not_example', title: 'Planning', summary_markdown: '- Rebecca: Send the plan\n- Maya: Update budget\n## Next Steps\n- Confirm the workshop\n  Check the date with the team.', web_url: 'https://notes.granola.ai/d/test', created_at: '2026-12-01T12:00:00Z' });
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
  assert.equal(data.suggestions.length, 2);
  assert.equal(data.suggestions[0].text, 'Send the plan');
  assert.equal(data.suggestions[0].meetingId, 'not_example');
  assert.equal(data.suggestions[1].ownership, 'unspecified');
  assert.equal(data.suggestions[1].details, 'Check the date with the team.');
  assert.equal(data.cursor, 'next-page');
  assert.deepEqual(data.scannedMeetingIds, ['not_example']);
  assert.ok(calls.every(call => call.auth === 'Bearer fake-granola-key'));
  assert.equal(JSON.stringify(data).includes('fake-granola-key'), false);
});

test('Next Steps retains each action with its paragraph and nested context', () => {
  const result = extractActions('### Next Steps\n\n- **Send a partner a follow-up note next week**\n\n  Thank them and request product feedback.\n- **Send the advisor a business recap**\n\n  They will share it with their team.\n  - Include the current plan\n### Decisions\n- Keep the budget unchanged', ['Rebecca']);
  assert.deepEqual(result.map(x => x.text), ['Send a partner a follow-up note next week', 'Send the advisor a business recap']);
  assert.equal(result[0].details, 'Thank them and request product feedback.');
  assert.match(result[1].details, /Include the current plan/);
  assert.ok(result.every(x => x.ownership === 'unspecified'));
});
test('explicit other owners and completed items stay out of personal review', () => {
  const notes = '## Action items\n- Maya: Send deck\n- Sam will share the materials\n- [x] Send the completed recap\n- Confirm dates\n## Maya’s next steps\n- Prepare the invoice';
  assert.deepEqual(extractActions(notes, ['Rebecca']).map(x => x.text), ['Confirm dates']);
});
test('a longer next step flags a short existing task as a possible match', () => {
  assert.equal(matchTask('Send A24 a follow-up note next week', [{ text: 'A24 follow-up' }]).exact, false);
});

test('owner suffixes and shared owner lists exclude others while retaining my actions', () => {
  const notes = '## Next Steps\n- Create a work email (Maya)\n- Confirm samples (Maya, Jordan)\n- Prepare the onboarding doc (Rebecca)\n- Agree travel dates (Jordan, Rebecca)\n- Send the partner a follow-up note\n  Ask for product feedback.\n- Send the advisor a recap\n  Sam will share with his team next week.\n- Schedule a workshop (January)\n- Follow up with a vendor (optional)';
  const result = extractActions(notes, ['Rebecca']);
  assert.deepEqual(result.map(x => x.text), ['Prepare the onboarding doc (Rebecca)', 'Agree travel dates (Jordan, Rebecca)', 'Send the partner a follow-up note', 'Send the advisor a recap', 'Schedule a workshop (January)', 'Follow up with a vendor (optional)']);
  assert.equal(result[0].ownership, 'named');
});
test('named participant headings and explicit owner fields are honored', () => {
  const notes = '## Next Steps\n### Maya\n- Upload the files\n### Rebecca\n- Review the brief\n## Action items\n- Confirm the date\n  Owner: Jordan\n- Send a recap to Sam\n  Sam will forward it to his team.';
  assert.deepEqual(extractActions(notes, ['Rebecca'], ['Maya Chen', 'Jordan Smith']).map(x => x.text), ['Review the brief', 'Send a recap to Sam']);
});
test('recipient mentions and completed task notes do not reassign ownership', () => {
  const { actionOwnership } = require('../granola.js');
  assert.equal(actionOwnership('Send Maya the deck', ['Rebecca']), 'unspecified');
  assert.equal(actionOwnership('Contact the vendor (Alex) for proofs', ['Rebecca']), 'unspecified');
  assert.equal(actionOwnership('Draft a summary for the supplier (Maya)', ['Rebecca']), 'other');
  assert.equal(actionOwnership('Review the deck — Jordan', ['Rebecca']), 'other');
  assert.equal(actionOwnership('Send Sam a recap', ['Rebecca'], 'Sam will share with his team.'), 'unspecified');
});

test('joint explicit assignments retain actions that include me', () => {
  assert.deepEqual(extractActions('## Actions\n- Rebecca and Maya: Send the plan\n- Jordan and Rebecca will confirm the date\n- Maya and Jordan: Review the invoice', ['Rebecca']).map(x => x.text), ['Send the plan', 'confirm the date']);
});
