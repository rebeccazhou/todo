const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sort, safeURL, weekKey, isCompletionArchived, linkSource } = require('../workflow.js');
const fixtures = [
  {id:'a',text:'Zulu',status:'waiting',due_date:null,sortOrder:0,createdAt:'2026-01-01'},
  {id:'b',text:'Alpha',status:'todo',due_date:'2026-12-10',sortOrder:1,createdAt:'2026-03-01'},
  {id:'c',text:'Beta',status:'backlog',due_date:'2026-12-02',sortOrder:2,createdAt:'2026-02-01'},
];
test('sorting preserves manual order and source array', () => {
  assert.deepEqual(sort(fixtures,'name').map(t=>t.id),['b','c','a']);
  assert.deepEqual(sort(fixtures,'manual',true).map(t=>t.id),['a','b','c']);
  assert.deepEqual(fixtures.map(t=>t.id),['a','b','c']);
});
test('missing due dates sort last in both directions', () => {
  assert.deepEqual(sort(fixtures,'due').map(t=>t.id),['c','b','a']);
  assert.deepEqual(sort(fixtures,'due',true).map(t=>t.id),['b','c','a']);
});
test('status order follows the workflow', () => assert.deepEqual(sort(fixtures,'status').map(t=>t.id),['c','b','a']));
test('only safe URL schemes and Slack message links are accepted', () => {
  for(const url of ['javascript:alert(1)','data:text/html,x','file:///tmp/a']) assert.equal(safeURL(url),null);
  assert.equal(safeURL('https://example.com/x',true),null);
  assert.equal(safeURL('https://team.slack.com.evil.com/archives/C123/p123',true),null);
  assert.ok(safeURL('https://team.slack.com/archives/C123/p123?thread_ts=123',true));
});
test('Monday boundary respects timezone and DST', () => {
  assert.equal(weekKey('2026-12-07T04:59:59Z','America/New_York'),'2026-11-30');
  assert.equal(weekKey('2026-12-07T05:00:00Z','America/New_York'),'2026-12-07');
  assert.equal(weekKey('2026-03-09T03:59:59Z','America/New_York'),'2026-03-02');
  assert.equal(weekKey('2026-03-09T04:00:00Z','America/New_York'),'2026-03-09');
});

test('completed tasks archive at fourteen elapsed days, not at the Monday boundary', () => {
  const task = { completed: true, completedAt: '2026-11-29T17:00:00Z' };
  assert.equal(isCompletionArchived(task, '2026-11-30T17:00:00Z'), false);
  assert.equal(isCompletionArchived(task, '2026-12-13T16:59:59.999Z'), false);
  assert.equal(isCompletionArchived(task, '2026-12-13T17:00:00Z'), true);
  assert.equal(isCompletionArchived(task, '2026-12-20T17:00:00Z'), true);
});
test('reopened tasks leave the archive and completing again starts a new window', () => {
  assert.equal(isCompletionArchived({completed:false, completedAt:'2026-01-01'}), false);
  assert.equal(isCompletionArchived({completed:true, completed_at:'2026-12-02T17:00:00Z'}, '2026-12-03T17:00:00Z'), false);
  assert.equal(isCompletionArchived({completed:true, completedAt:null}), true);
  assert.equal(isCompletionArchived({completed:true, completedAt:'invalid'}), true);
});

test('source labels reflect the actual URL and reject lookalike domains', () => {
  assert.equal(linkSource('https://notes.granola.ai/d/example'), 'Granola');
  assert.equal(linkSource('https://docs.google.com/document/d/example'), 'Doc');
  assert.equal(linkSource('https://team.slack.com/archives/C123/p123'), 'Slack');
  assert.equal(linkSource('https://docs.google.com/spreadsheets/d/example'), 'Sheet');
  assert.equal(linkSource('https://notes.granola.ai.evil.example/x'), 'notes.granola.ai.evil.example');
  assert.equal(linkSource('javascript:alert(1)'), 'Link');
});

test('explicit archiving keeps recent completions out of active views and reopening clears the effect', () => {
  const task = { completed: true, completed_at: '2026-12-07T13:00:00Z', archived_at: '2026-12-07T13:05:00Z' };
  assert.equal(isCompletionArchived(task, '2026-12-07T13:06:00Z'), true);
  assert.equal(isCompletionArchived({ ...task, completed: false }), false);
  assert.equal(isCompletionArchived({ ...task, archived_at: null }, '2026-12-07T13:06:00Z'), false);
  assert.equal(task.completed_at, '2026-12-07T13:00:00Z');
});
