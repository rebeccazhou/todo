// Slack's personal read state is authoritative. Missing read state stays unknown.
export function slackThread(url: string, channel: string) {
  try {
    const parsed = new URL(url);
    const match = parsed.pathname.match(/^\/archives\/([CG][A-Z0-9]+)\/p(\d{10,})(\d{6})\/?$/);
    if (parsed.protocol !== 'https:' || !/^[a-z0-9-]+\.slack\.com$/.test(parsed.hostname) || !match || match[1] !== channel) return null;
    const ts = parsed.searchParams.get('thread_ts') || `${match[2]}.${match[3]}`;
    return /^\d+\.\d{6}$/.test(ts) ? { channel, ts } : null;
  } catch { return null; }
}

const timestamp = (value: unknown) => typeof value === 'string' && /^\d+\.\d{6}$/.test(value) ? BigInt(value.replace('.', '')) : null;
export function matchesSlackReader(auth: Record<string, unknown>, identity: { team_id: string; slack_user_id: string }) {
  return !auth.bot_id && auth.team_id === identity.team_id && auth.user_id === identity.slack_user_id;
}
export function threadUnread(messages: Array<Record<string, unknown>>, viewer: string, hasMore = false): boolean | null {
  const parent = messages[0];
  if (!parent) return null;
  if (Number.isInteger(parent.unread_count) && Number(parent.unread_count) >= 0) return Number(parent.unread_count) > 0;
  const lastRead = timestamp(parent.last_read);
  if (lastRead === null) return null;
  if (messages.slice(1).some(message => message.user !== viewer && (timestamp(message.ts) ?? 0n) > lastRead)) return true;
  if (hasMore || Number(parent.reply_count || 0) > messages.length - 1) return null;
  return false;
}
