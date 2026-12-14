import crypto from 'node:crypto';

/** A Discord snowflake: 17–20 digits. Anything else is not a message or channel id. */
const SNOWFLAKE = /^\d{17,20}$/;

export const MAX_BATCH = 500;
export const MAX_CONTENT = 4000;
export const MAX_AUTHOR = 80;
export const MAX_CHANNEL_NAME = 60;

export interface CleanMessage {
  message_id: string;
  channel_id: string;
  channel_name: string | null;
  author: string | null;
  posted_at: Date | null;
  content: string;
  reply_to: string | null;
  has_attachment: boolean;
}

export interface NormalizeResult {
  messages: CleanMessage[];
  dropped: Array<{ reason: string; message_id?: string }>;
}

/** Strip control characters but keep newlines and tabs, then collapse runs of blank lines. */
export function cleanContent(s: string): string {
  return s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
    .slice(0, MAX_CONTENT);
}

function capped(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim().slice(0, max);
  return s === '' ? null : s;
}

/**
 * Validate and normalise an inbound capture batch. Everything here is pure so it can be
 * unit-tested without a database: the body arrives from a public endpoint and is untrusted.
 * Nothing is interpreted as an instruction — it is stored as text for the extractor to read.
 */
export function normalizeBatch(raw: unknown, now: Date): NormalizeResult {
  const out: NormalizeResult = { messages: [], dropped: [] };
  const list = (raw as { messages?: unknown })?.messages;
  if (!Array.isArray(list)) {
    out.dropped.push({ reason: 'body must be {"messages": [...]}' });
    return out;
  }
  if (list.length > MAX_BATCH) {
    out.dropped.push({ reason: `batch too large (${list.length} > ${MAX_BATCH}); extra messages ignored` });
  }

  const seen = new Set<string>();
  const futureLimit = now.getTime() + 2 * 24 * 60 * 60 * 1000;

  for (const item of list.slice(0, MAX_BATCH)) {
    const m = item as Record<string, unknown>;
    const id = typeof m?.['message_id'] === 'string' ? m['message_id'] : '';
    if (!SNOWFLAKE.test(id)) {
      out.dropped.push({ reason: 'message_id is not a Discord snowflake' });
      continue;
    }
    if (seen.has(id)) {
      out.dropped.push({ reason: 'duplicate within batch', message_id: id });
      continue;
    }
    const channelId = typeof m['channel_id'] === 'string' ? m['channel_id'] : '';
    if (!SNOWFLAKE.test(channelId)) {
      out.dropped.push({ reason: 'channel_id is not a Discord snowflake', message_id: id });
      continue;
    }
    const content = typeof m['content'] === 'string' ? cleanContent(m['content']) : '';
    if (content === '') {
      out.dropped.push({ reason: 'empty content', message_id: id });
      continue;
    }

    let postedAt: Date | null = null;
    if (typeof m['posted_at'] === 'string') {
      const t = new Date(m['posted_at']);
      if (!Number.isNaN(t.getTime()) && t.getTime() <= futureLimit) postedAt = t;
    }
    const replyTo = typeof m['reply_to'] === 'string' && SNOWFLAKE.test(m['reply_to']) ? m['reply_to'] : null;

    seen.add(id);
    out.messages.push({
      message_id: id,
      channel_id: channelId,
      channel_name: capped(m['channel_name'], MAX_CHANNEL_NAME),
      author: capped(m['author'], MAX_AUTHOR),
      posted_at: postedAt,
      content,
      reply_to: replyTo,
      has_attachment: m['has_attachment'] === true,
    });
  }
  return out;
}

/** Constant-time HMAC-SHA256 check over the raw request body. */
export function verifySignature(secret: string, rawBody: Buffer | string, header: string | undefined): boolean {
  if (!secret || !header) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const given = header.trim().toLowerCase().replace(/^sha256=/, '');
  if (given.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(given, 'hex'));
  } catch {
    return false;
  }
}

/** Fixed-window request counter, keyed by caller. Keeps a public endpoint from being a free firehose. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(private readonly max: number, private readonly windowMs: number) {}

  allow(key: string, now = Date.now()): boolean {
    const cur = this.hits.get(key);
    if (!cur || now >= cur.resetAt) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      if (this.hits.size > 1000) {
        for (const [k, v] of this.hits) if (now >= v.resetAt) this.hits.delete(k);
      }
      return true;
    }
    cur.count++;
    return cur.count <= this.max;
  }
}
