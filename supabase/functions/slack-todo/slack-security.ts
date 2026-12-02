export async function verifySlackSignature(request: Request, raw: string, secret: string, now = Date.now()) {
  const timestamp = request.headers.get('x-slack-request-timestamp') || '';
  if (!/^\d+$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300 || !secret) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`v0:${timestamp}:${raw}`));
  const expected = 'v0=' + [...new Uint8Array(signature)].map(b => b.toString(16).padStart(2, '0')).join('');
  const actual = request.headers.get('x-slack-signature') || '';
  if (expected.length !== actual.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  return difference === 0;
}
