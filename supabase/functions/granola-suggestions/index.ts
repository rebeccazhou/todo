import { createClient } from 'npm:@supabase/supabase-js@2.57.4';
import '../../../granola.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply({ error: 'Use POST.' }, 405);
  try {
    const authorization = req.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ')) return reply({ error: 'Sign in to Todo first.' }, 401);
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: authorization } } });
    const { data: { user }, error } = await supabase.auth.getUser();
    if (error || !user) return reply({ error: 'Sign in to Todo first.' }, 401);
    if (Number(req.headers.get('content-length')) > 16000) return reply({ error: 'Request too large.' }, 413);
    const input = await req.json();
    // The personal key is used only for this request and is never persisted or logged.
    const key = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    const aliases = Array.isArray(input.aliases) ? input.aliases.filter((x: unknown) => typeof x === 'string' && x.length < 100).slice(0, 8) : [];
    if (!key || key.length > 1000 || !aliases.length) return reply({ error: 'Enter a Granola API key and your name as it appears in notes.' }, 400);
    const url = new URL('https://public-api.granola.ai/v1/notes');
    url.searchParams.set('created_after', new Date(Date.now() - 14 * 86400000).toISOString());
    url.searchParams.set('page_size', '10');
    if (typeof input.cursor === 'string' && input.cursor.length < 4000) url.searchParams.set('cursor', input.cursor);
    const headers = { Authorization: `Bearer ${key}` };
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
    if (!response.ok) return reply({ error: response.status === 401 ? 'Granola rejected this API key.' : response.status === 429 ? 'Granola is busy. Try again shortly.' : 'Granola could not return notes. Check your plan and API access.' }, 502);
    const page = await response.json();
    const suggestions = [];
    let failed = 0;
    const scannedMeetingIds = [];
    // Sequential reads respect Granola's sustained rate limit.
    for (const note of page.notes ?? []) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      const detail = await fetch(`https://public-api.granola.ai/v1/notes/${encodeURIComponent(note.id)}`, { headers, signal: AbortSignal.timeout(15000) });
      if (!detail.ok) { failed++; continue; }
      const full = await detail.json();
      const participants = [full.owner?.name, ...(Array.isArray(full.attendees) ? full.attendees.map((person: any) => person.name || person.display_name) : [])].filter((name: unknown) => typeof name === 'string');
      const actions = (globalThis as any).GranolaSuggestions.extractActions(full.summary_markdown || full.summary_text || '', aliases, participants);
      scannedMeetingIds.push(full.id);
      for (const action of actions) suggestions.push({ ...action, meetingId: full.id, meetingTitle: full.title || 'Meeting', meetingAt: full.calendar_event?.scheduled_start_time || full.created_at, sourceUrl: (globalThis as any).GranolaSuggestions.safeUrl(full.web_url) });
    }
    return reply({ suggestions, scannedMeetingIds, cursor: page.hasMore ? page.cursor : null, scanned: (page.notes ?? []).length, failed });
  } catch {
    return reply({ error: 'Could not fetch Granola notes. Try again.' }, 502);
  }
});
