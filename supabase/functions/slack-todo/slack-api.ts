export class SlackAPIError extends Error {
  constructor(public method: string, public code: string) { super(`Slack ${method}: ${code}`); }
}
export async function callSlack(method: string, body: Record<string, unknown>, token: string, transport: typeof fetch = fetch) {
  const url = new URL(`https://slack.com/api/${method}`);
  const readChannel = ['conversations.info', 'conversations.replies'].includes(method);
  if (readChannel) for (const [key, value] of Object.entries(body)) url.searchParams.set(key, String(value));
  const response = await transport(url, {
    method: readChannel ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, ...(!readChannel ? { 'Content-Type': 'application/json; charset=utf-8' } : {}) },
    ...(!readChannel ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(1800),
  });
  const result = await response.json();
  if (!result.ok) throw new SlackAPIError(method, String(result.error || 'request_failed'));
  return result;
}
