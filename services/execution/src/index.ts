// execution-service: rate-limited Alpaca client, risk gate, trade_intents
// poller, order submission, reconciliation, NAV tracker, market_snapshots
// writer.
//
// Invariant (Ship Order §2): this process holds ALPACA_KEY/ALPACA_SECRET
// and exec_role DB credentials only. It must have no LLM/Anthropic
// dependency of any kind, and must never accept inbound traffic from the
// public internet. This is enforced here at runtime and should also be
// enforced in CI (Ship Order M1: credential-boundary guard).

if (process.env['ANTHROPIC_API_KEY']) {
  throw new Error(
    'execution-service must never hold an LLM credential — credential isolation violated',
  );
}

// Validate required env vars before importing modules that throw on missing vars
const requiredVars = [
  'EXEC_DATABASE_URL',
  'ALPACA_KEY',
  'ALPACA_SECRET',
  'WATCH_SYMBOLS',
] as const;

for (const varName of requiredVars) {
  if (!process.env[varName]) {
    throw new Error(`[execution] ${varName} is required`);
  }
}

import cron from 'node-cron';
import { reportIfAlpacaAuth } from './alpaca-auth.js';
import { pool } from './db.js';
import { syncShortStops } from './short-stops.js';
import { runScreen, todaysCandidates } from './screen-runner.js';
import { watchReversals } from './reversal-watch.js';
import { claimAndSubmit } from './claim-loop.js';
import { writeSnapshot, writeCryptoSnapshot } from './snapshot-writer.js';
import { writeNews } from './news-writer.js';
import { syncDailyBars } from './bars-cache.js';
import { startTradeStream, stopStream } from './trade-stream.js';
import { runEodReconciliation } from './reconciliation.js';

// Start trade stream
startTradeStream();

// Claim loop: run every 2 seconds
const claimInterval = setInterval(() => {
  claimAndSubmit().catch((err) => {
    console.error('[execution] claim-loop uncaught error', err);
    reportIfAlpacaAuth('claim-loop', err);
  });
}, 2_000);

// Snapshot writer: every 5 minutes during market hours (9–16 ET, Mon–Fri)
cron.schedule(
  '*/5 9-16 * * 1-5',
  () => {
    writeSnapshot().catch((err) => {
      console.error('[execution] snapshot-writer cron error', err);
    reportIfAlpacaAuth('snapshot-writer', err);
    });
  },
  { timezone: 'America/New_York' },
);

// Run snapshot once on boot
writeSnapshot().catch((err) => {
  console.error('[execution] snapshot-writer boot error', err);
    reportIfAlpacaAuth('snapshot-writer (boot)', err);
});

// Crypto snapshot: every 5 minutes, 24/7 (only runs if WATCH_CRYPTO_SYMBOLS is set)
// Daily bars: refresh the cache once a day, after the close. A daily bar is final once the
// session ends, so this is the only time it needs fetching — the 5-minute snapshot writer reads
// the cache.
//
// The boot sync below does NOT guarantee the cache is warm before the first snapshot: the boot
// snapshot above starts concurrently and neither is awaited. That race is handled where it
// belongs, in the snapshot writer, which syncs a symbol on demand when the cache misses — that
// also covers a symbol added to WATCH_SYMBOLS between daily syncs, which reordering would not.
const watchForBars = (process.env['WATCH_SYMBOLS'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
cron.schedule('30 16 * * 1-5', () => {
  void syncDailyBars(watchForBars);
}, { timezone: 'America/New_York' });

void syncDailyBars(watchForBars);

// News for the morning brief. 07:40 ET weekdays, 20 minutes before control-plane builds the
// brief at 08:00 — control-plane cannot fetch this itself, since its credential guard forbids
// Alpaca keys. Never throws; a missing news tier degrades the brief, nothing more.
// 06:00 ET, NOT 07:40. The brief is a Render cron, and Render cron schedules are UTC with no
// timezone option, so it fires at a FIXED 12:00 UTC — which is 07:00 ET in winter and 08:00 ET in
// summer. This job uses node-cron with a timezone, so it is fixed in ET and drifts in UTC. At
// 07:40 ET the two cross over: 12:40 UTC in EST, which is AFTER the brief, so every winter brief
// would report "no news" while the fetch ran forty minutes later.
//
// 06:00 ET is 11:00 UTC in EST and 10:00 UTC in EDT — comfortably before 12:00 UTC either way.
// Whenever either schedule changes, check the ordering in BOTH halves of the year.
cron.schedule('0 6 * * 1-5', () => {
  void writeNews();
}, { timezone: 'America/New_York' });

cron.schedule('*/5 * * * *', () => {
  writeCryptoSnapshot().catch((err) => {
    console.error('[execution] crypto snapshot-writer cron error', err);
    reportIfAlpacaAuth('crypto snapshot-writer', err);
  });
});

// Run crypto snapshot once on boot
writeCryptoSnapshot().catch((err) => {
  console.error('[execution] crypto snapshot-writer boot error', err);
    reportIfAlpacaAuth('crypto snapshot-writer (boot)', err);
});

// Protective stops for shorts: checked every minute, held by the broker in between.
cron.schedule('* * * * *', () => { void syncShortStops(); });
void syncShortStops();

// Morning candidate screen, 06:30 ET weekdays: settled bars from the prior session, well before
// the 09:30 council. On boot, run it only if today's picks are missing (a restart keeps them).
cron.schedule('30 6 * * 1-5', () => { void runScreen(); }, { timezone: 'America/New_York' });
void todaysCandidates().then((p) => {
  const day = new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short' });
  if (p.length === 0 && !['Sat', 'Sun'].includes(day)) void runScreen();
});

// News and chart reversal check on HELD positions only. Alerts; never trades.
cron.schedule('*/10 * * * *', () => { void watchReversals(); });
void watchReversals();

// EOD reconciliation: 4:35 PM ET on weekdays
cron.schedule(
  '35 16 * * 1-5',
  () => {
    runEodReconciliation().catch((err) => {
      console.error('[execution] reconciliation cron error', err);
    reportIfAlpacaAuth('reconciliation', err);
    });
  },
  { timezone: 'America/New_York' },
);

// Graceful shutdown
process.on('SIGTERM', () => {
  void (async () => {
    console.log('[execution] SIGTERM received, shutting down');
    clearInterval(claimInterval);
    stopStream();
    await pool.end();
    process.exit(0);
  })();
});

console.log('[execution] started');
