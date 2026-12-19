import { DUST_MARKET_VALUE_USD, toIntentTicker } from './tickers.js';
import type { MarketSnapshot } from '@trading-council/contracts';
import { managePosition, STOCK_MANAGE_CONFIG } from '@trading-council/sizer';
import { pool } from './db.js';
import { writeExitIntent, writeAddIntent } from './journal.js';
import { loadPositionSnapshots, loadPositionState } from './position-state.js';

/**
 * Stock position management: the +30% / -20% strategy, finally given a caller.
 *
 * Runs at the start of every stock cycle, before the council proposes anything new, so a position
 * is managed before capital is considered for another one.
 *
 *   -12%  -> DE-RISK: sell half when the tape says the fall is unfinished (shallow-loss band only)
 *   +15%+ -> trail instead of a flat target, so a winner is not capped
 *   recovered to break-even after an 8% drawdown -> exit whole rather than hold for the target
 *   +30%  -> exit, take_profit (suppressed while the trail is governing)
 *   -20%  -> ADD one tranche if the sell-off has demonstrably stabilised
 *         -> EXIT at the loss (no_recovery_expected) if the evidence is still bearish
 *         -> HOLD if the only objection is our own capacity
 *   -35%  -> hard price stop, overriding everything
 *
 * After an add, the ladder exits at the LOWERED average cost: `recovery` for a profit (still below
 * the original entry) or `loss_reduction` for a reduced loss once a recovery stalls.
 *
 * TWO THINGS TO UNDERSTAND BEFORE TOUCHING THIS:
 *
 * 1. **Stock positions already have broker-side brackets.** The entry submitted a stop and target
 *    that sit at Alpaca and fire without us. This manager is a SECOND opinion that can act earlier
 *    — at +30%, at the -20% branch, or on the bearish-evidence exit. Execution resolves the
 *    conflict by closing the position through Alpaca's close-position endpoint, which cancels the
 *    live bracket legs in the same call (see order-submitter). Never submit a managed stock exit
 *    as an ordinary order: you would end up with two competing exits on one position.
 *
 * 2. **Dry-run by default**, like crypto. `STOCK_EXIT_DRY_RUN` must be literally `'false'` to place
 *    anything. The crypto sleeve spent a month frozen because that flag was never flipped, so the
 *    log line below names the variable explicitly rather than making someone grep for it.
 */

interface HeldStock {
  ticker: string;
  qty: number;
  avgEntry: number;
}

/** Stocks only: crypto is handled by runCryptoExits, which has its own config and no brackets. */
function parseHeldStocks(raw: unknown): HeldStock[] {
  const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!Array.isArray(arr)) return [];
  const out: HeldStock[] = [];
  for (const p of arr as Array<Record<string, unknown>>) {
    // Alpaca reports crypto as "BTCUSD" (no slash); normalise first or it passes as a stock.
    const ticker = toIntentTicker(String(p['ticker'] ?? ''));
    const qty = parseFloat(String(p['qty'] ?? '0'));
    const avgEntry = parseFloat(String(p['avg_entry_price'] ?? '0'));
    // A '/' marks a crypto pair. Long-only: managePosition does not model shorts, so a negative
    // quantity is skipped rather than mishandled.
    const mv = Math.abs(parseFloat(String(p['market_value'] ?? 'NaN')));
    const isDust = Number.isFinite(mv) && mv < DUST_MARKET_VALUE_USD;
    if (ticker && !ticker.includes('/') && qty > 0 && avgEntry > 0 && !isDust) {
      out.push({ ticker, qty, avgEntry });
    }
  }
  return out;
}

export async function runStockExits(snapshot: MarketSnapshot, snapshotId: string): Promise<void> {
  if (process.env['STOCK_EXITS_ENABLED'] === 'false') return;
  const exitDry = process.env['STOCK_EXIT_DRY_RUN'] !== 'false';
  const addDry = process.env['STOCK_AVERAGING_DRY_RUN'] !== 'false';

  const snapshots = await loadPositionSnapshots();
  const held = parseHeldStocks(snapshots[0]?.positions);
  if (held.length === 0) return;

  const navRow = await pool.query<{
    nav_usd: string; drawdown_fraction: string; daily_pnl_usd: string; halt_level: number;
  }>(
    `SELECT nav_usd, drawdown_fraction, daily_pnl_usd, halt_level
       FROM nav_history ORDER BY as_of DESC LIMIT 1`,
  );
  const nav = navRow.rows[0];
  const navUsd = parseFloat(nav?.nav_usd ?? '0');
  const drawdownFraction = parseFloat(nav?.drawdown_fraction ?? '0');
  const dailyPnlUsd = parseFloat(nav?.daily_pnl_usd ?? '0');
  const haltLevel = nav?.halt_level ?? 0;

  for (const pos of held) {
    const sym = snapshot.symbols[pos.ticker];
    const last = sym?.last;
    if (!(typeof last === 'number' && last > 0)) {
      console.log(`[stock-exits] ${pos.ticker}: no price in snapshot, skipping`);
      continue;
    }

    const state = await loadPositionState(snapshots, pos.ticker, last);
    if (state.inFlight !== null) {
      console.log(`[stock-exits] ${pos.ticker}: a ${state.inFlight} intent is still in flight, skipping`);
      continue;
    }

    // Daily closes oldest -> newest, which is what the stabilisation check expects.
    const recentCloses = (sym?.bars_1d ?? [])
      .map((b) => b.c)
      .filter((c): c is number => typeof c === 'number' && c > 0);

    const decision = managePosition(
      {
        entryPrice: pos.avgEntry,
        lastPrice: last,
        qty: pos.qty,
        navUsd,
        haltLevel,
        drawdownFraction,
        dailyPnlUsd,
        adds: state.adds,
        derisks: state.derisks,
        lastAddPrice: state.lastAddPrice,
        lastAddAt: state.lastAddAt,
        highestSinceEntry: state.highestSinceEntry,
        lowestSinceEntry: state.lowestSinceEntry,
        // `openedAt` is deliberately NOT passed: it would switch on the calendar time exit, which
        // has never applied to stocks and is a strategy decision rather than a bug fix.
        prevClose: typeof sym?.prev_close === 'number' ? sym.prev_close : null,
        volumeZ: typeof sym?.volume_z_20d === 'number' ? sym.volume_z_20d : null,
        recentCloses,
        now: new Date(),
      },
      STOCK_MANAGE_CONFIG,
    );

    const tag = (dry: boolean) => (dry ? '[stock-exits][DRY RUN]' : '[stock-exits]');

    if (decision.action === 'hold') {
      console.log(`[stock-exits] ${pos.ticker}: HOLD — ${decision.detail}${
        decision.blockers.length > 0 ? ` | blockers: ${decision.blockers.join('; ')}` : ''
      }`);
      continue;
    }

    if (decision.action === 'exit') {
      if (exitDry) {
        console.log(
          `${tag(true)} would SELL ${pos.ticker} qty=${pos.qty} reason=${decision.reason} — ` +
            `${decision.detail}. Set STOCK_EXIT_DRY_RUN=false on control-plane to enable.`,
        );
        continue;
      }
      await writeExitIntent({
        ticker: pos.ticker, qty: pos.qty, lastPrice: last, navUsd, snapshotId,
        reason: decision.reason ?? 'stop_loss', detail: decision.detail,
      });
      console.log(`${tag(false)} SELL intent written: ${pos.ticker} reason=${decision.reason}`);
      continue;
    }

    if (decision.action === 'derisk') {
      // A partial sell, sized by the manager. Executed through the same managed-exit path as a
      // full exit — which is cancel-then-sell with an explicit quantity, so a partial quantity is
      // handled correctly (close-position would liquidate everything).
      //
      // ONE CONSEQUENCE TO KNOW: that path cancels the symbol's open orders first, so if the
      // entry's bracket legs are live they go away and the REMAINING shares keep no broker-side
      // stop. The remainder stays managed in software — this function runs once per weekday and
      // still applies hardStopFraction to it — but the protection is ours, not Alpaca's. Logged
      // explicitly rather than left for someone to discover from an unprotected position.
      const sellQty = Math.floor(decision.sellQty ?? 0);
      if (!(sellQty > 0)) {
        console.log(`[stock-exits] ${pos.ticker}: de-risk rounds to 0 whole shares, holding`);
        continue;
      }
      if (exitDry) {
        console.log(
          `${tag(true)} would SELL ${sellQty}/${pos.qty} ${pos.ticker} (partial de-risk) — ` +
            `${decision.detail}. Set STOCK_EXIT_DRY_RUN=false on control-plane to enable.`,
        );
        continue;
      }
      await writeExitIntent({
        ticker: pos.ticker, qty: sellQty, lastPrice: last, navUsd, snapshotId,
        reason: 'derisk', detail: decision.detail,
      });
      console.log(
        `${tag(false)} PARTIAL SELL intent written: ${pos.ticker} ${sellQty}/${pos.qty} — ` +
          `the remaining ${pos.qty - sellQty} keep no broker-side bracket, only this manager`,
      );
      continue;
    }

    // action === 'add'
    const notional = decision.notionalUsd ?? 0;
    if (!(notional > 0)) continue;
    if (addDry) {
      console.log(
        `${tag(true)} would BUY ${pos.ticker} $${notional.toFixed(0)} at ${last} — ${decision.detail}. ` +
          `Set STOCK_AVERAGING_DRY_RUN=false on control-plane to enable.`,
      );
      continue;
    }
    await writeAddIntent({
      // Whole shares: Alpaca rejects fractional quantities on anything that may carry a bracket.
      ticker: pos.ticker, qty: Math.floor(notional / last), lastPrice: last, navUsd, snapshotId,
      reason: 'averaging_add', detail: decision.detail,
    });
    console.log(`${tag(false)} ADD intent written: ${pos.ticker} $${notional.toFixed(0)}`);
  }
}
