import { describe, it, expect } from 'vitest';
import { fetchFredSeries, fetchMacroSeries } from './fred.js';

const ok = (observations: Array<{ date: string; value: string }>): typeof fetch =>
  (async () => ({ ok: true, status: 200, json: async () => ({ observations }) })) as unknown as typeof fetch;

describe('fetchFredSeries', () => {
  it('returns values oldest → newest with the newest date', async () => {
    const r = await fetchFredSeries('T10Y2Y', 'k', 400, ok([
      { date: '2026-12-10', value: '0.55' },
      { date: '2026-12-11', value: '0.58' },
    ]));
    expect(r.values).toEqual([0.55, 0.58]);
    expect(r.asOf).toBe('2026-12-11');
  });

  it('maps FRED\'s "." missing marker to null, NOT to zero', async () => {
    // A market holiday is a gap, not a reading. Mapping it to 0 would drag every percentile and
    // make a closed market look like a VIX collapse.
    const r = await fetchFredSeries('VIXCLS', 'k', 400, ok([
      { date: '2026-12-24', value: '14.2' },
      { date: '2026-12-25', value: '.' },
      { date: '2026-12-26', value: '14.8' },
    ]));
    expect(r.values).toEqual([14.2, null, 14.8]);
    expect(r.asOf).toBe('2026-12-26');  // the holiday does not become the as-of date
  });

  it('throws on an HTTP error rather than returning a neutral series', async () => {
    const bad = (async () => ({ ok: false, status: 429 })) as unknown as typeof fetch;
    await expect(fetchFredSeries('VIXCLS', 'k', 400, bad)).rejects.toThrow('HTTP 429');
  });

  it('throws when the series is empty', async () => {
    await expect(fetchFredSeries('VIXCLS', 'k', 400, ok([]))).rejects.toThrow('no observations');
  });
});

describe('fetchMacroSeries', () => {
  it('fetches all three series', async () => {
    const r = await fetchMacroSeries('k', ok([{ date: '2026-12-11', value: '1.0' }]));
    expect(Object.keys(r.series).sort()).toEqual(['creditSpread', 'termSpread', 'vix']);
    expect(r.failures).toEqual([]);
  });

  it('keeps the series that succeeded when one fails, and names the failure', async () => {
    // scoreMacroRegime needs only MIN_INPUTS legs, so two of three is still a real reading.
    // Reporting the gap beats reporting nothing.
    let n = 0;
    const flaky = (async () => {
      n += 1;
      if (n === 2) return { ok: false, status: 500 };
      return { ok: true, status: 200, json: async () => ({ observations: [{ date: '2026-12-11', value: '1.0' }] }) };
    }) as unknown as typeof fetch;

    const r = await fetchMacroSeries('k', flaky);
    expect(Object.keys(r.series)).toHaveLength(2);
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toContain('BAMLH0A0HYM2');
  });

  it('reports every failure when FRED is entirely down', async () => {
    const down = (async () => ({ ok: false, status: 503 })) as unknown as typeof fetch;
    const r = await fetchMacroSeries('k', down);
    expect(r.series).toEqual({});
    expect(r.failures).toHaveLength(3);
  });
});
