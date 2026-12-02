import { deliverTask, taskMessage, type DeliveryJob } from '../supabase/functions/slack-todo/slack-posts.ts';
import { SlackAPIError } from '../supabase/functions/slack-todo/slack-api.ts';
const assert = (ok: unknown, message = 'Assertion failed') => { if (!ok) throw new Error(message); };
const fixture = (): DeliveryJob => ({ task_id: '00000000-0000-0000-0000-000000000001', lease_token: 'lease', team: 'T123', channel: 'C123', message_ts: null, redacted: false, removed: false,
  task: { id: '00000000-0000-0000-0000-000000000001', text: 'Prepare the event brief', assignee: 'Vivian', assignee_slack_id: 'U123', creator: 'Rebecca', status: 'progress', period: 'future', due_date: '2026-12-10', scheduled_week: '2026-12-07', category_label: 'Soft Services', notes: 'Bring two venue options', supporting_links: [{ url: 'https://docs.google.com/document/d/test', label: 'Event brief' }] } });
Deno.test('Slack task post includes assignment, due date, status, timing, category, notes and links', () => {
  const message = taskMessage(fixture(), 'https://example.com/'); const content = JSON.stringify(message);
  for (const value of ['Prepare the event brief','Vivian','Dec 10','In Progress','Next Week','Soft Services','Rebecca','Bring two venue options','docs.google.com']) assert(content.includes(value), `Missing ${value}`);
  assert(message.unfurl_links === false && message.unfurl_media === false);
  assert(!message.blocks.some(block => block.fields), 'Metadata should not use a two-column field grid');
  assert(message.blocks[0].text.text.includes('https://example.com/?task='), 'The task title should open To Do');
  assert(message.blocks[1].type === 'context' && !message.blocks[1].elements[0].text.includes('\n'));
  assert(!content.includes('<@U123>'), 'Routine task metadata should use quiet names, without mention highlighting');
  assert(taskMessage({ ...fixture(), redacted: true }, 'https://example.com/').text === 'This task is now private.');
  assert(!JSON.stringify(taskMessage({ ...fixture(), redacted: true }, 'https://example.com/')).includes('venue'));
});
Deno.test('long notes fit Slack blocks and unsafe supporting links are excluded', () => {
  const job = fixture(); job.task!.notes = 'a'.repeat(10000); job.task!.supporting_links!.push({ url: 'javascript:alert(1)', label: 'Unsafe' });
  const message = taskMessage(job, 'https://example.com/');
  assert(message.blocks.length < 50);
  assert(message.blocks.every(block => !block.text || block.text.text.length <= 3000));
  assert(message.blocks.filter(block => block.text?.text.startsWith('aaa')).map(block => block.text.text).join('').length === 10000);
  assert(!JSON.stringify(message).includes('javascript:'));
});
function delivery(job: DeliveryJob) {
  const calls: Array<{ method: string; body: any }> = [], writes: Array<{ action: string; payload: any }> = [];
  const store = async (action: string, _task: string, _token: string, payload?: any) => { if (action === 'claim') return job; writes.push({ action, payload }); };
  const slack = async (method: string, body: any) => {
    calls.push({ method, body });
    if (method === 'auth.test') return { team_id: 'T123', url: 'https://example.slack.com/' };
    if (method === 'conversations.info') return { channel: { is_private: true } };
    return { ts: '1796241468.283109' };
  };
  return { calls, writes, store, slack };
}
Deno.test('new task posts once; edits update the same parent without thread replies', async () => {
  const job = fixture(), f = delivery(job);
  await deliverTask(job.task_id, 'dispatch', f.store, f.slack, 'https://example.com/');
  assert(f.calls.at(-1)?.method === 'chat.postMessage');
  assert(f.calls.at(-1)?.body.client_msg_id === job.task_id);
  assert(f.writes[0].action === 'finish');
  job.message_ts = f.writes[0].payload.ts;
  await deliverTask(job.task_id, 'dispatch', f.store, f.slack, 'https://example.com/');
  assert(f.calls.at(-1)?.method === 'chat.update');
  assert(f.calls.at(-1)?.body.ts === job.message_ts);
  assert(f.calls.every(call => !('thread_ts' in call.body)));
});
Deno.test('ambiguous first delivery locks against duplicate reposts; known rejections can retry', async () => {
  for (const error of [new DOMException('timeout', 'TimeoutError'), new SlackAPIError('chat.postMessage', 'not_in_channel')]) {
    const job = fixture(), f = delivery(job);
    const slack = async (method: string, body: any) => { if (method === 'chat.postMessage') throw error; return f.slack(method, body); };
    await deliverTask(job.task_id, 'dispatch', f.store, slack, 'https://example.com/');
    assert(f.writes[0].action === 'fail');
    assert(f.writes[0].payload.uncertain === (error instanceof DOMException));
  }
});
Deno.test('wrong Slack workspace never receives task contents', async () => {
  const job = fixture(), f = delivery(job);
  await deliverTask(job.task_id, 'dispatch', f.store, async () => ({ team_id: 'T999' }), 'https://example.com/');
  assert(f.calls.length === 0 && f.writes[0].action === 'fail');
});
