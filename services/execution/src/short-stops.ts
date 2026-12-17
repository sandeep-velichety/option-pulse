import { sendAlert } from '@trading-council/alerts';
import { alpaca } from './alpaca.js';
import { reportIfAlpacaAuth } from './alpaca-auth.js';
import {
  planShortStops, DEFAULT_TRAIL_PERCENT, SHORT_STOP_PREFIX, type OpenOrder,
} from './short-stop-plan.js';

/**
 * Keeps one GTC trailing buy-stop at Alpaca for every unprotected short. The broker holds it, so
 * it works while this process is down. SHORT_STOPS_ENABLED=false stops new placements AND
 * cancellations; it does not remove stops already at the broker.
 */
let running = false;
let unprotectedLastSweep = new Set<string>();

export async function syncShortStops(): Promise<void> {
  if (process.env['SHORT_STOPS_ENABLED'] === 'false' || running) return;
  running = true;
  try {
    // ORDERS FIRST, then positions. Reversed, a stop filling between the two reads would look like
    // an unprotected short, and the replacement would open a long.
    const raw = await alpaca.trading.orders.getAllOrders({ status: 'open', limit: 500, nested: true });
    const flat = raw.flatMap((o) => [o, ...(o.legs ?? [])]);
    const orders: OpenOrder[] = flat.map((o) => ({
      id: o.id ?? '', symbol: o.symbol ?? '', side: String(o.side ?? ''),
      clientOrderId: o.clientOrderId ?? '',
      remainingQty: Number(o.qty ?? 0) - Number(o.filledQty ?? 0),
    }));
    const positions = await alpaca.trading.positions.getAllOpenPositions();
    const account = await alpaca.trading.account.getAccount();

    const cfg = Number(process.env['SHORT_STOP_TRAIL_PERCENT']);
    const plan = planShortStops(
      positions.map((p) => ({
        symbol: p.symbol, qty: Number(p.qty), avgEntry: Number(p.avgEntryPrice),
        price: Number(p.currentPrice),
      })),
      orders, Number(account.equity ?? 0), cfg >= 1 && cfg <= 50 ? cfg : DEFAULT_TRAIL_PERCENT,
    );

    for (const c of plan.cancel) {
      await alpaca.trading.orders.deleteOrderByOrderID({ orderId: c.orderId });
      console.log(`[short-stops] cancelled ${c.symbol} stop: ${c.why}`);
    }

    // Two consecutive sweeps must agree, so a briefly stale position never gets a second stop.
    const confirmed = plan.place.filter((p) => unprotectedLastSweep.has(p.symbol));
    unprotectedLastSweep = new Set(plan.place.map((p) => p.symbol));
    for (const p of confirmed) {
      try {
        await alpaca.trading.orders.trailingStop({
          symbol: p.symbol, side: 'buy', qty: p.qty, trailPercent: p.trailPercent, timeInForce: 'gtc',
          // Same id within a 10-minute window: two instances overlapping in a deploy cannot both place.
          clientOrderId: `${SHORT_STOP_PREFIX}${p.symbol}-${p.qty}-${Math.floor(Date.now() / 600_000)}`,
        });
        const msg = `buy-stop for ${p.qty} ${p.symbol}, trailing ${p.trailPercent}% (starts near $${p.initialStop.toFixed(2)})`;
        console.log(`[short-stops] placed ${msg}`);
        await sendAlert(`Short protected: ${p.symbol}`, msg).catch(() => {});
      } catch (err) {
        console.error(`[short-stops] ${p.symbol} STILL UNPROTECTED:`, err instanceof Error ? err.message : err);
        reportIfAlpacaAuth('short-stops', err);
      }
    }
  } catch (err) {
    console.error('[short-stops] sweep failed', err instanceof Error ? err.message : err);
    reportIfAlpacaAuth('short-stops', err);
  } finally {
    running = false;
  }
}
