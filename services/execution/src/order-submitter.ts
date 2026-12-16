import { TradeIntent } from '@trading-council/contracts';
import { sendAlert } from '@trading-council/alerts';
import { alpaca } from './alpaca.js';
import { reportIfAlpacaAuth } from './alpaca-auth.js';
import { pool } from './db.js';

export async function submitOrder(
  intentRow: Record<string, unknown>,
): Promise<void> {
  // Parse and validate the row against the TradeIntent schema
  let intent: TradeIntent;
  try {
    intent = TradeIntent.parse(intentRow);
  } catch (err) {
    const intentId = intentRow['intent_id'] ?? 'unknown';
    console.error(
      `[execution] order-submitter: schema validation failed for intent ${intentId}`,
      err,
    );
    try {
      await pool.query(
        `UPDATE trade_intents SET status = 'rejected' WHERE intent_id = $1`,
        [intentId],
      );
    } catch (dbErr) {
      console.error(
        `[execution] order-submitter: failed to reject intent ${intentId}`,
        dbErr,
      );
    }
    return;
  }

  // Paper mode guard — always use paper; refuse live
  const appMode = process.env['APP_MODE'];
  if (appMode && appMode !== 'paper') {
    console.warn(
      `[execution] order-submitter: APP_MODE=${appMode} is not 'paper'; refusing to switch to live. Staying on paper.`,
    );
  }

  // 1. Place the order. Only a failure HERE means no order exists at the broker.
  let order;
  try {
    // Crypto symbols contain '/' (e.g. BTC/USD). Alpaca paper does not support
    // bracket orders for crypto — submit a plain market order instead.
    const isCrypto = intent.ticker.includes('/');
    // Defence in depth: stock orders are brackets (and may be shorts), which Alpaca only accepts in
    // whole shares. Never send a fractional stock quantity, even from an older/stale intent.
    const orderQty = isCrypto ? Number(intent.qty) : Math.floor(Number(intent.qty));
    if (!(orderQty > 0)) {
      throw new Error(`quantity ${intent.qty} rounds to 0 whole shares for ${intent.ticker}`);
    }
    // A MANAGED EXIT is a sell written by the position manager, identified by the exit_reason the
    // control-plane puts in `bracket` (exec_role cannot read `decisions`, so that field is the
    // only channel). It must NOT go down the bracket path below: the entry's own bracket legs are
    // still live at Alpaca, and submitting a second bracket whose take-profit and stop are both
    // `lastPrice` would either be rejected or leave two competing exit orders on one position.
    //
    // Alpaca's close-position endpoint cancels the symbol's open orders AND liquidates in one
    // call, which is exactly the semantics needed. Crypto never has brackets, so it keeps the
    // plain market path.
    const exitReason = (intent.bracket as { exit_reason?: string } | null | undefined)?.exit_reason;
    const isManagedExit = intent.side === 'sell' && typeof exitReason === 'string' && exitReason !== '';

    if (isManagedExit && !isCrypto) {
      console.log(
        `[execution] order-submitter: managed exit ${intent.ticker} qty=${orderQty} reason=${exitReason} ` +
          `— closing position (cancels any open bracket legs)`,
      );
      // A managed stock exit is cancel-then-sell, NOT Alpaca's close-position endpoint.
      //
      // close-position would be one call and does cancel the bracket legs for you, but it accepts
      // no `clientOrderId`, so Alpaca assigns its own and the resulting fill never matches
      // `orders.client_order_id` — fill-writer discards it as "non-council". That is exactly the
      // bug that left `fills` empty for the entire life of this system, and it would have left the
      // outcome writer unable to score a single stock exit.
      //
      // So: cancel the symbol's open orders (the entry's bracket legs, which would otherwise
      // compete with or reject this sell), then submit a plain market sell carrying our own id.
      const openOrders = await alpaca.trading.orders.getAllOrders({
        status: 'open',
        symbols: [intent.ticker],
        limit: 50,
      });
      for (const o of openOrders) {
        // `id` is optional on the SDK's Order type; skip anything without one rather than
        // sending `undefined` as an order id.
        if (!o.id) continue;
        try {
          await alpaca.trading.orders.deleteOrderByOrderID({ orderId: o.id });
          console.log(`[execution] order-submitter: cancelled ${intent.ticker} leg ${o.id}`);
        } catch (err) {
          // A leg that already filled or expired cannot be cancelled, and that is fine — the
          // point is only that no live leg competes with the sell below.
          console.warn(
            `[execution] order-submitter: could not cancel ${o.id}: ` +
              `${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      order = await alpaca.trading.orders.market({
        symbol: intent.ticker,
        side: 'sell',
        qty: orderQty,
        timeInForce: 'day',
        clientOrderId: intent.client_order_id,
      });
    } else {
    order = isCrypto
      ? await alpaca.trading.orders.market({
          symbol: intent.ticker,
          side: intent.side,
          qty: Number(intent.qty),
          timeInForce: 'gtc', // 'day' is invalid for crypto on Alpaca
          // MUST be set, or Alpaca generates its own id and every fill for this order is
          // dropped. fill-writer matches an incoming fill to `orders.client_order_id`, which
          // stores OUR id; without echoing it to Alpaca the two never match and the fill is
          // discarded as "non-council". That silently empties `fills`, and with it post-mortems
          // and every row the outcome writer would ever score.
          clientOrderId: intent.client_order_id,
        })
      : await alpaca.trading.orders.bracket({
          symbol: intent.ticker,
          side: intent.side,
          qty: orderQty,
          // See the note on the crypto branch: without this, fills are never matched.
          clientOrderId: intent.client_order_id,
          ...(intent.order_type === 'limit' && intent.limit_price != null
            ? { limitPrice: Math.round(Number(intent.limit_price) * 100) / 100 }
            : {}),
          // Whole cents only: Alpaca rejects sub-penny prices above $1 (also rounds older intents).
          takeProfit: { limitPrice: Math.round(intent.bracket.take_profit_price * 100) / 100 },
          stopLoss: { stopPrice: Math.round(intent.bracket.stop_loss_price * 100) / 100 },
        });
    }
  } catch (err) {
    console.error(
      `[execution] order-submitter: Alpaca error for intent ${intent.intent_id}`,
      err,
    );
    reportIfAlpacaAuth('order placement', err);
    try {
      await pool.query(
        `UPDATE trade_intents SET status = 'failed' WHERE intent_id = $1`,
        [intent.intent_id],
      );
      await sendAlert(
        `Order failed: ${intent.ticker} ${intent.side}`,
        `Intent ${intent.intent_id} failed.\nTicker: ${intent.ticker}\nSide: ${intent.side}\nNotional: $${intent.notional_usd}\nError: ${err instanceof Error ? err.message : String(err)}`,
      ).catch(() => {});
    } catch (dbErr) {
      console.error(
        `[execution] order-submitter: failed to mark intent ${intent.intent_id} as failed`,
        dbErr,
      );
    }
    return;
  }

  // 2. The order now EXISTS at the broker. Bookkeeping failures below must never mark the
  //    intent 'failed' (that previously left live, untracked positions and let the council
  //    re-propose the same trade). Record what we can and alert loudly instead.
  try {
    await pool.query(
      `INSERT INTO orders
         (intent_id, client_order_id, alpaca_order_id, ticker, side, qty, order_type, alpaca_status, raw_response)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        intent.intent_id,
        intent.client_order_id,
        order.id,
        intent.ticker,
        intent.side,
        intent.qty,
        intent.order_type,
        order.status,
        JSON.stringify(order),
      ],
    );

    await pool.query(
      `UPDATE trade_intents SET status = 'submitted' WHERE intent_id = $1`,
      [intent.intent_id],
    );

    console.log(
      `[execution] order-submitter: submitted ${intent.ticker} ${intent.side} x${intent.qty} — alpaca_order_id=${order.id}`,
    );
  } catch (err) {
    console.error(
      `[execution] order-submitter: order ${order.id} PLACED but bookkeeping failed for intent ${intent.intent_id}`,
      err,
    );
    // Best effort: still mark it submitted so it is not re-claimed and re-placed.
    await pool
      .query(`UPDATE trade_intents SET status = 'submitted' WHERE intent_id = $1`, [intent.intent_id])
      .catch(() => {});
    await sendAlert(
      `Order placed but NOT recorded: ${intent.ticker} ${intent.side}`,
      `Alpaca order ${order.id} exists for intent ${intent.intent_id} (${intent.ticker} ${intent.side} x${intent.qty}) ` +
        `but writing the orders row failed: ${err instanceof Error ? err.message : String(err)}\n` +
        `Reconcile manually in Alpaca.`,
    ).catch(() => {});
  }
}
