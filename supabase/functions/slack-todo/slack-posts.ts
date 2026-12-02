import { SlackAPIError } from './slack-api.ts';

export type TaskDetails = {
  id: string; text: string; assignee?: string; assignee_slack_id?: string; creator?: string;
  status: string; period: string; due_date?: string; scheduled_week?: string; review_week?: string;
  category_label?: string; notes?: string; supporting_links?: Array<{ url: string; label?: string }>;
  attention_name?: string; attention_note?: string;
};
export type DeliveryJob = {
  task_id: string; lease_token: string; team: string; channel: string; message_ts: string | null;
  task: TaskDetails | null; redacted: boolean; removed: boolean;
};
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function link(url: string, label: string) {
  try {
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;
    return `<${parsed.href.replaceAll('|', '%7C')}|${escape(label).replaceAll('|', '¦')}>`;
  } catch { return null; }
}
const date = (value: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T12:00:00Z`));
const section = (text: string, markdown = false) => ({ type: 'section', text: { type: markdown ? 'mrkdwn' : 'plain_text', text, ...(markdown ? { verbatim: true } : { emoji: false }) } });
export function taskMessage(job: DeliveryJob, appURL: string) {
  if (job.redacted || !job.task) {
    const text = job.removed ? 'Task removed from To Do.' : 'This task is now private.';
    return { text, blocks: [section(text)], attachments: [], unfurl_links: false, unfurl_media: false };
  }
  const task = job.task;
  const url = new URL(appURL); url.searchParams.set('task', task.id);
  const status = ({ backlog: 'Backlog', todo: 'To Do', progress: 'In Progress', waiting: 'Waiting', complete: 'Complete' } as Record<string, string>)[task.status] || task.status;
  const timing = task.review_week ? 'Needs weekly review' : ({ week: 'This Week', future: 'Next Week', backlog: 'Backlog' } as Record<string, string>)[task.period] || task.period;
  const assignee = task.assignee_slack_id && /^[UW][A-Z0-9]+$/.test(task.assignee_slack_id) ? `<@${task.assignee_slack_id}>` : escape(task.assignee || 'Unassigned');
  const fields = [
    { type: 'mrkdwn', text: `*Assigned to*\n${assignee}` },
    { type: 'plain_text', text: `Status\n${status}` },
    { type: 'plain_text', text: `Timing\n${timing}${task.scheduled_week ? ` · week of ${date(task.scheduled_week)}` : ''}` },
    ...(task.due_date ? [{ type: 'plain_text', text: `Due\n${date(task.due_date)}` }] : []),
    ...(task.category_label ? [{ type: 'plain_text', text: `Category\n${task.category_label}` }] : []),
    ...(task.creator ? [{ type: 'plain_text', text: `Added by\n${task.creator}` }] : []),
  ];
  const blocks: any[] = [section(task.text.slice(0, 2800)), { type: 'section', fields }];
  let notes = task.notes || '';
  const shortened = notes.length > 18000;
  notes = notes.slice(0, 18000);
  while (notes.length) {
    let end = Math.min(notes.length, 2800);
    if (end < notes.length && /[\uD800-\uDBFF]/.test(notes[end - 1])) end--;
    blocks.push(section(notes.slice(0, end))); notes = notes.slice(end);
  }
  if (shortened) blocks.push(section('The rest of the notes are available in To Do.'));
  if (task.attention_name && task.attention_note) blocks.push(section(`Needs input from ${task.attention_name}: ${task.attention_note}`.slice(0, 2800)));
  for (const source of (task.supporting_links || []).slice(0, 30)) {
    const reference = link(source.url, source.label || 'Supporting link');
    if (reference && reference.length <= 2800) blocks.push(section(reference, true));
  }
  blocks.push(section(link(url.href, 'Open To Do')!, true));
  return { text: `${task.text}\nAssigned to ${task.assignee || 'Unassigned'} · ${status}${task.due_date ? ` · Due ${date(task.due_date)}` : ''}\n${url.href}`, blocks, attachments: [], unfurl_links: false, unfurl_media: false };
}

type JobStore = (action: string, task: string, token: string, payload?: Record<string, unknown>) => Promise<any>;
type Slack = (method: string, payload: Record<string, unknown>) => Promise<any>;
export async function deliverTask(taskId: string, dispatchToken: string, store: JobStore, slack: Slack, appURL: string) {
  const job: DeliveryJob | null = await store('claim', taskId, dispatchToken);
  if (!job) return;
  let attempted = false, posted = false;
  try {
    const auth = await slack('auth.test', {});
    if (auth.team_id !== job.team) throw new Error('Slack bot belongs to another workspace');
    const info = await slack('conversations.info', { channel: job.channel });
    if (!info.channel?.is_private) throw new Error('Choose a private Slack channel');
    const message = taskMessage(job, appURL);
    attempted = true;
    const result = await slack(job.message_ts ? 'chat.update' : 'chat.postMessage', {
      channel: job.channel, ...message,
      ...(job.message_ts ? { ts: job.message_ts } : { client_msg_id: job.task_id }),
    });
    posted = true;
    const ts = job.message_ts || result.ts;
    const domain = new URL(auth.url).hostname;
    if (!/^[a-z0-9-]+\.slack\.com$/.test(domain) || !/^\d+\.\d{6}$/.test(ts)) throw new Error('Invalid Slack message response');
    await store('finish', taskId, job.lease_token, { ts, url: `https://${domain}/archives/${job.channel}/p${ts.replace('.', '')}` });
  } catch (error) {
    const ambiguous = !(error instanceof SlackAPIError) || ['fatal_error','internal_error','request_timeout','service_unavailable'].includes(error.code);
    await store('fail', taskId, job.lease_token, {
      uncertain: !job.message_ts && attempted && (posted || ambiguous),
      error: error instanceof SlackAPIError ? `${error.method}: ${error.code}` : posted ? 'Could not confirm Slack delivery' : 'Could not deliver the Slack task',
    });
  }
}
