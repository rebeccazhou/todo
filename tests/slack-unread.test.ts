import { matchesSlackReader, slackThread, threadUnread } from '../supabase/functions/slack-todo/slack-unread.ts';
const equal = (actual: unknown, expected: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`); };

Deno.test('thread lookup stays in the configured private channel and respects thread links', () => {
  const root = 'https://example.slack.com/archives/C123/p1796241468283109';
  equal(slackThread(root, 'C123'), { channel: 'C123', ts: '1796241468.283109' });
  equal(slackThread(`${root}?thread_ts=1796241000.123456`, 'C123'), { channel: 'C123', ts: '1796241000.123456' });
  equal(slackThread(root, 'C999'), null);
  equal(slackThread(root.replace('example.slack.com', 'slack.com.attacker.example'), 'C123'), null);
  equal(slackThread(`${root}?thread_ts=invalid`, 'C123'), null);
});

Deno.test('personal Slack read state cannot be replaced with a bot or another member', () => {
  const identity = { team_id: 'T123', slack_user_id: 'U123' };
  equal(matchesSlackReader({ team_id: 'T123', user_id: 'U123' }, identity), true);
  equal(matchesSlackReader({ team_id: 'T123', user_id: 'U999' }, identity), false);
  equal(matchesSlackReader({ team_id: 'T999', user_id: 'U123' }, identity), false);
  equal(matchesSlackReader({ team_id: 'T123', user_id: 'U123', bot_id: 'B123' }, identity), false);
});

Deno.test('an existing thread or new replies alone do not imply unread messages', () => {
  equal(threadUnread([{ reply_count: 2 }, { ts: '1796241000.000001' }], 'U123'), null);
  equal(threadUnread([{ unread_count: 0, reply_count: 2 }], 'U123'), false);
  equal(threadUnread([{ unread_count: 2 }], 'U123'), true);
});

Deno.test('read cursors distinguish unread replies, own replies, and incomplete pages', () => {
  const parent = { last_read: '1796241000.000001', reply_count: 1 };
  equal(threadUnread([parent, { user: 'U999', ts: '1796241000.000002' }], 'U123'), true);
  equal(threadUnread([parent, { user: 'U123', ts: '1796241000.000002' }], 'U123'), false);
  equal(threadUnread([parent, { user: 'U999', ts: '1796241000.000001' }], 'U123'), false);
  equal(threadUnread([parent], 'U123', true), null);
});
