/**
 * Decides which protective buy-stops should exist for short stock positions. Pure: no I/O.
 *
 * Only shorts with NO open buy order are covered; a council short already has bracket legs.
 * A buy-stop outliving its short would OPEN A LONG when triggered, so any stop of ours whose
 * quantity no longer matches the short is cancelled.
 */
export const SHORT_STOP_PREFIX = 'sstop-';
export const DEFAULT_TRAIL_PERCENT = 10;
/** The first stop may not risk more than this above the entry price... */
export const MAX_SHORT_LOSS_FRACTION = 0.2;
/** ...nor more than this share of the account. Both match the long-side rules. */
export const MAX_SHORT_LOSS_NAV_FRACTION = 0.02;
/** Used when a short is already past its loss limit: cover on the next tick up. */
const MIN_TRAIL_PERCENT = 1;

export interface ShortPosition { symbol: string; qty: number; avgEntry: number; price: number }
export interface OpenOrder {
  id: string; symbol: string; side: string; clientOrderId: string; remainingQty: number;
}
export interface StopPlan {
  cancel: Array<{ orderId: string; symbol: string; why: string }>;
  place: Array<{ symbol: string; qty: number; trailPercent: number; initialStop: number }>;
}

export function trailPercentFor(p: ShortPosition, navUsd: number, trail: number): number {
  const qty = Math.abs(p.qty);
  const limits = [p.avgEntry * (1 + MAX_SHORT_LOSS_FRACTION)];
  if (navUsd > 0) limits.push(p.avgEntry + (navUsd * MAX_SHORT_LOSS_NAV_FRACTION) / qty);
  const room = (Math.min(...limits) / p.price - 1) * 100;
  // Round DOWN so rounding can never push the stop past the limit.
  return Math.max(MIN_TRAIL_PERCENT, Math.floor(Math.min(trail, room) * 100) / 100);
}

export function planShortStops(
  positions: ReadonlyArray<ShortPosition>,
  orders: ReadonlyArray<OpenOrder>,
  navUsd: number,
  trail: number = DEFAULT_TRAIL_PERCENT,
): StopPlan {
  const plan: StopPlan = { cancel: [], place: [] };
  const shorts = new Map(
    positions.filter((p) => p.qty <= -1 && p.avgEntry > 0 && p.price > 0).map((p) => [p.symbol, p]),
  );
  const covered = new Set<string>();

  for (const o of orders) {
    if (o.side !== 'buy') continue;
    if (!o.clientOrderId.startsWith(SHORT_STOP_PREFIX)) {
      covered.add(o.symbol); // someone else's buy order (e.g. a bracket leg) already claims it
    }
  }
  for (const o of orders) {
    if (o.side !== 'buy' || !o.clientOrderId.startsWith(SHORT_STOP_PREFIX)) continue;
    const short = shorts.get(o.symbol);
    const why = !short ? 'no short position left'
      : covered.has(o.symbol) ? 'another buy order already covers it'
      : o.remainingQty !== Math.floor(Math.abs(short.qty)) ? 'quantity no longer matches'
      : null;
    if (why) plan.cancel.push({ orderId: o.id, symbol: o.symbol, why });
    else covered.add(o.symbol);
  }

  const cancelling = new Set(plan.cancel.map((c) => c.symbol));
  for (const p of shorts.values()) {
    // After a cancel, wait for the next sweep: the old order still holds the shares.
    if (covered.has(p.symbol) || cancelling.has(p.symbol)) continue;
    const trailPercent = trailPercentFor(p, navUsd, trail);
    plan.place.push({
      symbol: p.symbol, qty: Math.floor(Math.abs(p.qty)), trailPercent,
      initialStop: p.price * (1 + trailPercent / 100),
    });
  }
  return plan;
}
