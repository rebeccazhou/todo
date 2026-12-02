import { verifySlackSignature } from '../supabase/functions/slack-todo/slack-security.ts';
const secret = 'test-signing-secret';
const now = 1800000000000;
const raw = 'payload=%7B%22type%22%3A%22message_action%22%7D';
async function signed(timestamp = now / 1000) {
 const key = await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const digest = await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(`v0:${timestamp}:${raw}`));
 const signature = 'v0='+[...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('');
 return new Request('https://example.com',{method:'POST',headers:{'x-slack-request-timestamp':String(timestamp),'x-slack-signature':signature}});
}
function assert(value: unknown) { if (!value) throw new Error('Assertion failed'); }
Deno.test('valid Slack signature is accepted',async()=>assert(await verifySlackSignature(await signed(),raw,secret,now)));
Deno.test('changed payload is rejected',async()=>assert(!await verifySlackSignature(await signed(),raw+'x',secret,now)));
Deno.test('expired and future signatures are rejected',async()=>{
 assert(!await verifySlackSignature(await signed(now/1000-301),raw,secret,now));
 assert(!await verifySlackSignature(await signed(now/1000+301),raw,secret,now));
});
Deno.test('missing secret or signature is rejected',async()=>{
 assert(!await verifySlackSignature(await signed(),raw,'',now));
 assert(!await verifySlackSignature(new Request('https://example.com'),raw,secret,now));
});
