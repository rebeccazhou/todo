import { verifySlackSignature } from './slack-security.ts';
import { callSlack } from './slack-api.ts';
import { slackThread, threadUnread, matchesSlackReader } from './slack-unread.ts';
import { deliverTask } from './slack-posts.ts';
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.8';

declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void };

const env = (name: string) => Deno.env.get(name) || ({ TODO_APP_URL: 'https://rebeccazhou.github.io/todo/', TODO_APP_ORIGIN: 'https://rebeccazhou.github.io' } as Record<string,string>)[name] || '';
const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
function cors(request: Request) {
  const origin = request.headers.get('origin') || '';
  const allowed = new Set([env('TODO_APP_ORIGIN'), 'tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost']);
  return { ...(allowed.has(origin) ? { 'Access-Control-Allow-Origin': origin } : {}), 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Vary': 'Origin' };
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const plain = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
async function slack(method: string, body: Record<string, unknown>) {
  return await callSlack(method, body, env('SLACK_BOT_TOKEN'));
}
async function call(client: SupabaseClient, name: string, args: Record<string, unknown>): Promise<any> {
  const { data, error } = await client.rpc(name, args);
  if (error) throw error;
  return data;
}
const option = (id: string, name: string) => ({ text: { type: 'plain_text', text: name.slice(0, 75) }, value: id });
const inputBlock = (id: string, label: string, element: Record<string, unknown>, optional = false) => ({ type: 'input', block_id: id, label: { type: 'plain_text', text: label }, element: { ...element, action_id: 'value' }, optional });

async function openShortcut(payload: any) {
  const domain = payload.team.domain || new URL((await slack('auth.test', {})).url).hostname.replace(/\.slack\.com$/, '');
  if (!/^[a-z0-9-]+$/.test(domain) || !/^[A-Z0-9]+$/.test(payload.channel.id) || !/^\d+\.\d+$/.test(payload.message.ts)) throw new Error('Invalid Slack message source');
  const permalink = `https://${domain}.slack.com/archives/${payload.channel.id}/p${payload.message.ts.replace('.', '')}`;
  const context = await call(admin, 'slack_task_command', { team: payload.team.id, slack_user: payload.user.id, action: 'context', payload: { source_url: permalink } });
  const linkExisting = payload.callback_id === 'link_existing_todo';
  const members = context.members.map((m: any) => option(m.id, m.name));
  const categories = (context.categories || []).map((c: any) => option(c.id, c.name));
  const blocks = linkExisting ? [inputBlock('task', 'Task ID', { type: 'plain_text_input', placeholder: { type: 'plain_text', text: 'Paste the task ID from its app link' } })] : [
    inputBlock('name', 'Task name', { type: 'plain_text_input', initial_value: (payload.message.text || '').slice(0, 2000), max_length: 2000 }),
    inputBlock('owner', 'Assigned to', { type: 'static_select', options: members }),
    inputBlock('period', 'Weekly focus', { type: 'static_select', options: [option('week', 'This Week'), option('future', 'Next Week'), option('backlog', 'Backlog')], initial_option: option('backlog', 'Backlog') }),
    ...(categories.length ? [inputBlock('category', 'Category', { type: 'static_select', options: categories.slice(0, 100) }, true)] : []),
    inputBlock('notes', 'Notes', { type: 'plain_text_input', multiline: true, max_length: 3000 }, true),
  ];
  await slack('views.open', { trigger_id: payload.trigger_id, view: {
    type: 'modal', callback_id: linkExisting ? 'link_existing_todo_submit' : 'create_todo_submit', private_metadata: context.context_id,
    title: { type: 'plain_text', text: linkExisting ? 'Link to existing To Do' : 'Create To Do' },
    submit: { type: 'plain_text', text: linkExisting ? 'Link' : 'Create' }, close: { type: 'plain_text', text: 'Cancel' },
    blocks: [...blocks, { type: 'context', elements: [{ type: 'mrkdwn', text: 'Creates or links a shared task. The source message is saved as a supporting link. Private channel access does not change; add context in Notes when needed.' }] }],
  } });
}
async function submitShortcut(payload: any) {
  const values = payload.view.state.values;
  const value = (id: string) => values[id]?.value?.value;
  const selected = (id: string) => values[id]?.value?.selected_option?.value;
  const linkExisting = payload.view.callback_id === 'link_existing_todo_submit';
  if (!linkExisting && !value('name')?.trim()) return json({ response_action: 'errors', errors: { name: 'Enter a task name' } });
  try {
    const result = await call(admin, 'slack_task_command', { team: payload.team.id, slack_user: payload.user.id, action: linkExisting ? 'link' : 'create', payload: {
      context_id: payload.view.private_metadata,
      ...(linkExisting ? { id: value('task')?.trim() } : {
        text: value('name').trim(), owner_id: selected('owner'), period: selected('period') || 'backlog',
        ...(selected('category') ? { category: selected('category') } : {}), notes: value('notes') || '',
      }),
    } });
    const url = new URL(env('TODO_APP_URL')); url.searchParams.set('task', result.task.id);
    // A small success view contains the task link. No channel-wide notifications.
    return json({ response_action: 'update', view: { type: 'modal', callback_id: 'todo_saved', title: { type: 'plain_text', text: 'To Do saved' }, close: { type: 'plain_text', text: 'Done' }, blocks: [{ type: 'section', text: { type: 'mrkdwn', text: `<${url.href}|Open task> · Saved. Weekly proposals still require approval.` } }] } });
  } catch (error) {
    return json({ response_action: 'errors', errors: { [linkExisting ? 'task' : 'name']: error instanceof Error ? error.message : 'Could not save. Please retry.' } });
  }
}
async function unreadThreads(client: SupabaseClient, userId: string, body: any) {
  const ids = body.task_ids;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuid.test(body.workspace_id || '') || !Array.isArray(ids) || ids.length > 20 || !ids.every(id => typeof id === 'string' && uuid.test(id))) return json({ error: 'Choose up to 20 tasks in your workspace' }, 400);
  const { data: member, error: memberError } = await client.from('workspace_members').select('user_id').eq('workspace_id', body.workspace_id).eq('user_id', userId).maybeSingle();
  if (memberError || !member) return json({ error: 'Workspace access denied' }, 403);
  const { data: connection, error: connectionError } = await client.from('slack_connections').select('team_id,channel_id').eq('workspace_id', body.workspace_id).maybeSingle();
  const { data: identity, error: identityError } = await admin.from('slack_identities').select('team_id,slack_user_id').eq('workspace_id', body.workspace_id).eq('user_id', userId).maybeSingle();
  if (connectionError || identityError) return json({ error: 'Could not check your Slack connection' }, 503);
  if (!connection || !identity || identity.team_id !== connection.team_id) return json({ enabled: false, unread: {} });
  // Personal credentials stay in server secrets, never in the task/client tables.
  let tokens: Record<string, string> = {};
  try { tokens = JSON.parse(env('SLACK_USER_TOKENS') || '{}'); } catch { /* An invalid setup cannot enable badges. */ }
  const token = tokens[`${identity.team_id}:${identity.slack_user_id}`] || env('SLACK_USER_TOKEN');
  if (!token) return json({ enabled: false, unread: {} });
  const auth = await callSlack('auth.test', {}, token);
  // Never show another person's (or the bot's) read state as the current user's.
  if (!matchesSlackReader(auth, identity)) return json({ enabled: false, unread: {} });
  if (!ids.length) return json({ enabled: true, unread: {} });
  const { data: tasks, error } = await client.from('todos').select('id,discussion_url').eq('workspace_id', body.workspace_id).eq('visibility', 'shared').eq('approval', 'accepted').is('deleted_at', null).in('id', ids);
  if (error) return json({ error: 'Could not check task discussions' }, 503);
  const unread: Record<string, boolean | null> = {};
  // Bound concurrent Slack requests; no messages or read cursors are stored.
  for (let offset = 0; offset < (tasks || []).length; offset += 4) {
    await Promise.all(tasks!.slice(offset, offset + 4).map(async task => {
      const thread = slackThread(task.discussion_url || '', connection.channel_id);
      if (!thread) return;
      try {
        const result = await callSlack('conversations.replies', { ...thread, limit: 100 }, token);
        unread[task.id] = threadUnread(result.messages || [], identity.slack_user_id, result.has_more);
      } catch { unread[task.id] = null; }
    }));
  }
  return json({ enabled: true, unread });
}
async function appRequest(request: Request) {
  const authorization = request.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) return json({ error: 'Sign in first' }, 401);
  const client = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } });
  const { data: { user }, error } = await client.auth.getUser();
  if (error || !user) return json({ error: 'Invalid session' }, 401);
  const body = await request.json();
  if (body.action === 'unread_threads') return await unreadThreads(client, user.id, body);
  if (body.action !== 'start_discussion') return json({ error: 'Unknown action' }, 400);
  const { data: target } = await client.from('todos').select('workspace_id,visibility,approval,discussion_url').eq('id', body.task_id).is('deleted_at', null).maybeSingle();
  if (!target || target.visibility !== 'shared' || target.approval !== 'accepted') return json({ error: 'Shared task access required' }, 403);
  const { data: connection } = await client.from('slack_connections').select('notifications').eq('workspace_id', target.workspace_id).maybeSingle();
  if (connection?.notifications) return json(target.discussion_url ? { url: target.discussion_url } : { queued: true });
  // Reserve atomically before sending; private tasks and pending proposals fail here.
  const reserved = await call(client, 'discussion_command', { task: body.task_id, action: 'reserve' });
  if (reserved.url) return json({ url: reserved.url });
  let posted = false;
  try {
    const auth = await slack('auth.test', {});
    if (auth.team_id !== reserved.team) throw new Error('Slack bot belongs to another workspace');
    const info = await slack('conversations.info', { channel: reserved.channel });
    if (!info.channel?.is_private) throw new Error('Choose a private Slack channel');
    const link = new URL(env('TODO_APP_URL')); link.searchParams.set('task', body.task_id);
    const message = await slack('chat.postMessage', { channel: reserved.channel, text: `${plain(reserved.text)}\n<${link.href}|Open To Do>`, unfurl_links: false, unfurl_media: false, client_msg_id: reserved.token });
    posted = true;
    const domain = new URL(auth.url).hostname;
    const url = `https://${domain}/archives/${reserved.channel}/p${message.ts.replace('.', '')}`;
    await call(client, 'discussion_command', { task: body.task_id, action: 'finish', token: reserved.token, url });
    return json({ url });
  } catch (error) {
    // If a message may have been sent, retain the reservation for deliberate recovery,
    // preventing privacy changes or duplicate posts until the discussion is linked.
    if (!posted && !(error instanceof DOMException && error.name === 'TimeoutError')) {
      await call(client, 'discussion_command', { task: body.task_id, action: 'abort', token: reserved.token });
    }
    throw error;
  }
}
async function handleRequest(request: Request) {
  if (request.method === 'OPTIONS') return new Response('ok');
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  try {
    if ((request.headers.get('content-type') || '').includes('application/x-www-form-urlencoded')) {
      const raw = await request.text();
      if (!await verifySlackSignature(request, raw, env('SLACK_SIGNING_SECRET'))) return json({ error: 'Invalid Slack signature' }, 401);
      const payload = JSON.parse(new URLSearchParams(raw).get('payload') || '{}');
      if (payload.type === 'message_action' && ['create_todo', 'link_existing_todo'].includes(payload.callback_id)) {
        // Open the editable modal within Slack's short trigger lifetime.
        EdgeRuntime.waitUntil(openShortcut(payload).catch(() => console.error('Could not open To Do shortcut modal; check Slack configuration.')));
        return new Response('');
      }
      if (payload.type === 'view_submission' && ['create_todo_submit', 'link_existing_todo_submit'].includes(payload.view.callback_id)) return await submitShortcut(payload);
      return new Response('');
    }
    const body = await request.clone().json();
    if (body.action === 'sync_queued_task') {
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuid.test(body.task_id || '') || !uuid.test(body.dispatch_token || '')) return json({ error: 'Invalid delivery request' }, 400);
      await deliverTask(body.task_id, body.dispatch_token,
        (action, task, token, payload = {}) => call(admin, 'slack_sync_job', { action, task, token, payload }), slack, env('TODO_APP_URL'));
      return json({ ok: true });
    }
    return await appRequest(request);
  } catch (error) {
    // Never log task contents, signing secrets, request payloads, or tokens.
    return json({ error: error instanceof Error ? error.message : 'Request failed' }, 400);
  }
}
Deno.serve(async request => {
  const response = await handleRequest(request);
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(cors(request))) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
});
