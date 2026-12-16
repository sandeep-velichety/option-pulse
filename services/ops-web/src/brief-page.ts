import { esc } from './decisions-page.js';

/**
 * Renders the stored 08:00 ET morning brief.
 *
 * This page only READS. It cannot build a brief: ops-web holds `ops_role` (SELECT only) and its
 * credential guard throws if an Anthropic key is present, because it is the one surface exposed to
 * the public internet. control-plane writes the row; this renders it.
 *
 * Note what is deliberately NOT here: any recomputation. The brief is a snapshot of what was
 * knowable at 08:00, so a decision made that morning can be audited against the information that
 * actually existed. Refreshing this page must never change what it says.
 */

export interface BriefRow {
  brief_date: string | Date;
  generated_at: Date;
  macro_regime: { label: string; score: number | null; reason: string } | null;
  geo_regime: { label: string; score: number | null; reason: string } | null;
  size_multiplier: string | number;
  market: Array<{ symbol: string; last: number; prevClose: number; change: number; held: boolean }>;
  headlines: Array<{ headline: string; source: string; url?: string | null; relevance: string; matchedSymbols: string[] }>;
  positions: Array<{ ticker: string; qty: number; marketValue: number; unrealisedPl: number; unrealisedPct: number }>;
  exposures: string[];
  position_audit: string[] | null;
  warnings: string[];
  narrative: string | null;
  narrative_model: string | null;
}

const pct = (v: number): string => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(2)}%`;
const usd = (v: number): string => `${v < 0 ? '-' : ''}$${Math.abs(v).toFixed(2)}`;
const day = (d: string | Date): string => (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));

const RELEVANCE_LABEL: Record<string, string> = {
  held_position: 'HELD',
  watchlist: 'watchlist',
  broad_market: 'market',
};

export function renderBriefPage(b: BriefRow | null): string {
  const head = `<!doctype html><html><head><meta charset="utf-8">
<title>Morning Brief</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
 body{font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:0;padding:24px;background:#0f1115;color:#e6e6e6}
 .wrap{max-width:900px;margin:0 auto}
 h1{font-size:20px;margin:0 0 4px} .sub{color:#8b93a1;font-size:13px;margin-bottom:20px}
 .card{background:#171a21;border:1px solid #242934;border-radius:8px;padding:16px;margin-bottom:16px}
 h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:#8b93a1;margin:0 0 10px}
 .warn{background:#2a1f12;border-color:#5a3d16;color:#f0c478}
 .warn li{margin-bottom:4px}
 .narr{font-size:15px;line-height:1.7}
 table{width:100%;border-collapse:collapse} td,th{text-align:left;padding:5px 8px;border-bottom:1px solid #242934}
 th{color:#8b93a1;font-weight:500;font-size:12px} .num{text-align:right;font-variant-numeric:tabular-nums}
 .up{color:#4ade80} .down{color:#f87171} .held{color:#60a5fa;font-weight:600}
 .tag{font-size:11px;padding:1px 6px;border-radius:3px;background:#242934;color:#8b93a1}
 .tag.HELD{background:#1e3a5f;color:#93c5fd}
 a{color:#93c5fd;text-decoration:none} a:hover{text-decoration:underline}
 .nav{margin-bottom:18px}.nav a{margin-right:14px}
 .empty{color:#8b93a1;font-style:italic}
</style></head><body><div class="wrap">
<div class="nav"><a href="/">Dashboard</a><a href="/decisions">Decisions</a><a href="/brief">Brief</a></div>`;

  if (!b) {
    return `${head}<h1>Morning Brief</h1>
<div class="card"><p class="empty">No brief has been generated yet.</p>
<p class="empty">Briefs are written at 08:00 ET on weekdays by control-plane. If none appears after
that time, check that migration 006 has been applied and that the control-plane service is running.</p>
</div></div></body></html>`;
  }

  const multiplier = Number(b.size_multiplier);
  const regimeCard = (name: string, r: BriefRow['macro_regime']): string => {
    if (!r) return `<tr><td>${esc(name)}</td><td colspan="2" class="empty">not wired</td></tr>`;
    const cls = r.label === 'risk_on' ? 'up' : r.label === 'risk_off' ? 'down' : '';
    return `<tr><td>${esc(name)}</td><td class="${cls}">${esc(r.label)}</td>
      <td class="num">${r.score === null ? '—' : r.score.toFixed(2)}</td></tr>`;
  };

  return `${head}
<h1>Morning Brief — ${esc(day(b.brief_date))}</h1>
<div class="sub">Generated ${esc(b.generated_at.toISOString())} · a snapshot of what was known at 08:00 ET, not a live view</div>

${b.warnings.length > 0 ? `<div class="card warn"><h2>Data gaps</h2><ul>${
    b.warnings.map((w) => `<li>${esc(w)}</li>`).join('')
  }</ul></div>` : ''}

${b.narrative ? `<div class="card"><h2>Summary</h2><div class="narr">${
    esc(b.narrative).split('\n').filter(Boolean).map((p) => `<p>${p}</p>`).join('')
  }</div>${b.narrative_model ? `<div class="sub" style="margin:8px 0 0">written by ${esc(b.narrative_model)} over figures computed in code — it phrases facts, it does not forecast</div>` : ''}</div>` : ''}

<div class="card"><h2>Regime</h2>
<table><tr><th>Source</th><th>Reading</th><th class="num">Score</th></tr>
${regimeCard('Macro (bonds/credit/VIX)', b.macro_regime)}
${regimeCard('Geopolitical (GPR)', b.geo_regime)}
</table>
<p class="sub" style="margin:10px 0 0">Position size multiplier: <strong>${multiplier.toFixed(2)}×</strong>
${multiplier < 1 ? ' — strategies are permitted less than their full intended size' : ''}</p></div>

${b.exposures.length > 0 ? `<div class="card"><h2>Exposure</h2><ul>${
    b.exposures.map((e) => `<li>${esc(e)}</li>`).join('')
  }</ul></div>` : ''}

${(b.position_audit?.length ?? 0) > 0 ? `<div class="card"><h2>Position size audit</h2><ul>${
    b.position_audit!.map((a) => `<li>${esc(a)}</li>`).join('')
  }</ul><p class="sub" style="margin:8px 0 0">The risk gate checks an intent when it is created and
  never re-examines an open position, so this is reported rather than enforced — acting on a breach
  is a trading decision, not a compliance one.</p></div>` : ''}

<div class="card"><h2>Overnight moves</h2>
${b.market.length === 0 ? '<p class="empty">No priced symbols.</p>' : `<table>
<tr><th>Symbol</th><th class="num">Last</th><th class="num">Prior close</th><th class="num">Change</th></tr>
${b.market.map((m) => `<tr><td class="${m.held ? 'held' : ''}">${esc(m.symbol)}${m.held ? ' ●' : ''}</td>
  <td class="num">${m.last.toFixed(2)}</td><td class="num">${m.prevClose.toFixed(2)}</td>
  <td class="num ${m.change >= 0 ? 'up' : 'down'}">${pct(m.change)}</td></tr>`).join('')}
</table><p class="sub" style="margin:8px 0 0">● held</p>`}</div>

<div class="card"><h2>What happened</h2>
${b.headlines.length === 0 ? '<p class="empty">No news for this brief.</p>' : `<table>
${b.headlines.map((h) => `<tr><td><span class="tag ${esc(RELEVANCE_LABEL[h.relevance] === 'HELD' ? 'HELD' : '')}">${
    esc(RELEVANCE_LABEL[h.relevance] ?? h.relevance)
  }</span></td><td>${h.url ? `<a href="${esc(h.url)}" rel="noopener noreferrer" target="_blank">${esc(h.headline)}</a>` : esc(h.headline)}
  ${h.matchedSymbols.length > 0 ? `<span class="sub"> ${esc(h.matchedSymbols.join(', '))}</span>` : ''}
  </td><td class="sub">${esc(h.source)}</td></tr>`).join('')}
</table>`}</div>

<div class="card"><h2>Positions</h2>
${b.positions.length === 0 ? '<p class="empty">No open positions.</p>' : `<table>
<tr><th>Ticker</th><th class="num">Qty</th><th class="num">Value</th><th class="num">Unrealised</th><th class="num">%</th></tr>
${b.positions.map((p) => `<tr><td>${esc(p.ticker)}</td><td class="num">${p.qty}</td>
  <td class="num">${usd(p.marketValue)}</td>
  <td class="num ${p.unrealisedPl >= 0 ? 'up' : 'down'}">${usd(p.unrealisedPl)}</td>
  <td class="num ${p.unrealisedPct >= 0 ? 'up' : 'down'}">${pct(p.unrealisedPct)}</td></tr>`).join('')}
</table>`}</div>

</div></body></html>`;
}
