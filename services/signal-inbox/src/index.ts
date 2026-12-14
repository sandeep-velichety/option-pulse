// signal-inbox: the ONLY public-facing writer in the system.
//
// Hard invariant (see CLAUDE.md): a process reachable from the public internet holds no broker
// or LLM credential. This one holds `inbox_role`, which can INSERT into `signal_inbox` and
// nothing else — it cannot even SELECT the rows it wrote. Extraction happens later, in
// control-plane, which is unreachable from outside. Do not add credentials here.
if (process.env['ANTHROPIC_API_KEY'] || process.env['ALPACA_KEY'] || process.env['ALPACA_SECRET']) {
  throw new Error('signal-inbox must hold no Alpaca or Anthropic credentials — credential isolation violated');
}

import express from 'express';
import pg from 'pg';
import { normalizeBatch, verifySignature, RateLimiter, MAX_BATCH } from './validate.js';

const { Pool } = pg;

const dbUrl = process.env['INBOX_DATABASE_URL'];
if (!dbUrl) throw new Error('[signal-inbox] INBOX_DATABASE_URL is required (inbox_user, INSERT-only)');

const secret = (process.env['INBOX_SECRET'] ?? '').trim();
if (secret.length < 32) {
  throw new Error('[signal-inbox] INBOX_SECRET is required and must be at least 32 characters');
}

const dbPassword = (process.env['INBOX_DB_PASSWORD'] ?? process.env['PGPASSWORD'] ?? '').trim();
let urlHasPassword = false;
try { urlHasPassword = new URL(dbUrl).password !== ''; } catch { /* pg reports a malformed URL */ }
// pg discards an explicit `password` option when `connectionString` is set, but honours PGPASSWORD.
if (dbPassword && !urlHasPassword) process.env['PGPASSWORD'] = dbPassword;

const pool = new Pool({ connectionString: dbUrl, max: 3 });
const limiter = new RateLimiter(60, 60_000); // 60 posts/min per caller

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

// The raw body is what the HMAC is computed over, so capture it before parsing.
app.use('/inbox', express.raw({ type: '*/*', limit: '2mb' }));

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'signal-inbox' });
});

app.post('/inbox', async (req, res) => {
  const caller = req.ip ?? 'unknown';
  if (!limiter.allow(caller)) {
    res.status(429).json({ error: 'rate limited' });
    return;
  }

  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  if (!verifySignature(secret, raw, req.header('x-signature'))) {
    // Deliberately uninformative: a caller without the secret learns nothing about why.
    console.warn(`[signal-inbox] rejected unsigned/invalid request from ${caller}`);
    res.status(401).json({ error: 'unauthorized' });
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    res.status(400).json({ error: 'body is not valid JSON' });
    return;
  }

  const { messages, dropped } = normalizeBatch(parsed, new Date());
  if (messages.length === 0) {
    res.status(200).json({ stored: 0, dropped: dropped.length, notes: dropped.slice(0, 10) });
    return;
  }

  try {
    // One multi-row insert. No RETURNING: inbox_role has no SELECT privilege, by design.
    // rowCount tells us how many were new; ON CONFLICT swallows messages we already hold.
    const result = await pool.query(
      `INSERT INTO signal_inbox
         (message_id, channel_id, channel_name, author, posted_at, content, reply_to, has_attachment)
       SELECT * FROM UNNEST(
         $1::text[], $2::text[], $3::text[], $4::text[], $5::timestamptz[],
         $6::text[], $7::text[], $8::boolean[]
       )
       ON CONFLICT (message_id) DO NOTHING`,
      [
        messages.map((m) => m.message_id),
        messages.map((m) => m.channel_id),
        messages.map((m) => m.channel_name),
        messages.map((m) => m.author),
        messages.map((m) => m.posted_at),
        messages.map((m) => m.content),
        messages.map((m) => m.reply_to),
        messages.map((m) => m.has_attachment),
      ],
    );
    const stored = result.rowCount ?? 0;
    console.log(
      `[signal-inbox] accepted ${messages.length} message(s) from ${new Set(messages.map((m) => m.channel_id)).size} channel(s): ${stored} new, ${messages.length - stored} already held, ${dropped.length} dropped`,
    );
    res.status(200).json({ stored, duplicates: messages.length - stored, dropped: dropped.length });
  } catch (err) {
    console.error(`[signal-inbox] insert failed: ${err instanceof Error ? err.message : String(err)}`);
    res.status(503).json({ error: 'storage unavailable' });
  }
});

const port = Number(process.env['PORT'] ?? 3000);
const server = app.listen(port, () => {
  console.log(`[signal-inbox] listening on :${port} (max ${MAX_BATCH} messages/batch, INSERT-only role)`);
});

process.on('SIGTERM', () => {
  server.close(() => void pool.end().finally(() => process.exit(0)));
});
