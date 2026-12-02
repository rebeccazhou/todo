import { callSlack } from '../supabase/functions/slack-todo/slack-api.ts';

const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };

for (const method of ['conversations.info', 'conversations.replies']) Deno.test(`${method} sends its channel in the query and keeps the token in a header`, async () => {
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert(url.pathname === `/api/${method}`, 'Wrong method');
    assert(url.searchParams.get('channel') === 'C123', 'Slack must receive the channel argument');
    assert(init?.method === 'GET' && !init.body, 'Read request must not use a JSON body');
    assert(new Headers(init?.headers).get('Authorization') === 'Bearer test-token', 'Missing authentication');
    assert(!url.href.includes('test-token'), 'Token must not appear in the URL');
    return Response.json({ ok: true, channel: { id: 'C123', is_private: true } });
  };
  const result = await callSlack(method, { channel: 'C123' }, 'test-token', transport);
  assert(result.channel.is_private, 'Channel response was lost');
});

Deno.test('message writes preserve Slack markup and real line breaks in JSON', async () => {
  const text = 'To Do connection test\n<https://example.com/?task=123|Open To Do>';
  const transport: typeof fetch = async (_input, init) => {
    assert(init?.method === 'POST', 'Messages require POST');
    assert(JSON.parse(String(init?.body)).text === text, 'Message contents changed in transport');
    assert(new Headers(init?.headers).get('Content-Type')?.includes('application/json'), 'Missing JSON content type');
    return Response.json({ ok: true, ts: '123.456' });
  };
  await callSlack('chat.postMessage', { channel: 'C123', text }, 'test-token', transport);
});

Deno.test('Slack rejection identifies the failed method without exposing the token', async () => {
  const transport: typeof fetch = async () => Response.json({ ok: false, error: 'channel_not_found' });
  try {
    await callSlack('conversations.info', { channel: 'C123' }, 'test-token', transport);
    throw new Error('Expected rejection');
  } catch (error) {
    assert(error instanceof Error && error.message === 'Slack conversations.info: channel_not_found', 'Wrong rejection');
  }
});
