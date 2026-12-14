import { pool } from './db.js';
import { signalHash, computeExpiry } from './signals.js';
import type { ExtractedSignal, SignalRow } from './signals.js';

export interface InsertOutcome {
  inserted: number;
  duplicates: number;
  expired: number;
}

/** Save extracted signals. Duplicates (same source+ticker+view+quote) are skipped; already-expired ones are dropped. */
export async function insertSignals(
  signals: ReadonlyArray<ExtractedSignal>,
  meta: { source: string; model: string; now: Date },
): Promise<InsertOutcome> {
  const out: InsertOutcome = { inserted: 0, duplicates: 0, expired: 0 };
  for (const s of signals) {
    const expiresAt = computeExpiry(meta.now, s);
    if (expiresAt <= meta.now) {
      out.expired++;
      continue;
    }
    const posted = s.posted_at && !Number.isNaN(new Date(s.posted_at).getTime()) ? new Date(s.posted_at) : null;
    const r = await pool.query(
      `INSERT INTO expert_signals
         (source, raw_hash, author, posted_at, underlying, view, instrument, strike, expiry,
          entry_price, price_target, stop_price, horizon_days, expert_conviction, rationale,
          source_excerpt, expires_at, extractor_model)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       ON CONFLICT (raw_hash) DO NOTHING
       RETURNING signal_id`,
      [
        meta.source,
        signalHash(s, meta.source),
        s.author ?? null,
        posted,
        s.underlying,
        s.view,
        s.instrument,
        s.strike ?? null,
        s.expiry ?? null,
        s.entry_price ?? null,
        s.price_target ?? null,
        s.stop_price ?? null,
        s.horizon_days ?? null,
        s.expert_conviction ?? null,
        s.rationale,
        s.source_excerpt,
        expiresAt.toISOString(),
        meta.model,
      ],
    );
    if (r.rows.length > 0) out.inserted++;
    else out.duplicates++;
  }
  return out;
}

/**
 * Unexpired signals for the given tickers, newest first. Never throws: returns [] if the table does
 * not exist yet (migration 003 not applied) so a missing migration cannot break a council cycle.
 */
export async function loadActiveSignals(underlyings: ReadonlyArray<string>, limit = 12): Promise<SignalRow[]> {
  if (underlyings.length === 0) return [];
  try {
    const r = await pool.query<SignalRow>(
      `SELECT signal_id, underlying, view, instrument, strike, expiry, price_target, stop_price,
              horizon_days, expert_conviction, author, posted_at, ingested_at, rationale
         FROM expert_signals
        WHERE underlying = ANY($1) AND expires_at > NOW()
        ORDER BY COALESCE(posted_at, ingested_at) DESC
        LIMIT $2`,
      [underlyings, limit],
    );
    return r.rows;
  } catch {
    return [];
  }
}
