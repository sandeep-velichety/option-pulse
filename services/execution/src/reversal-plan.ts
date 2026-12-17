/** Pure reversal logic: headline tone, and how strong the combined evidence is. No I/O. */
export interface HeldNews { id: number; headline: string; symbols: string[]; url: string | null; createdAt: Date }
export type Tone = 'good' | 'bad' | 'unclear';

// Events only. Price words ("surges", "falls") are left out on purpose: they restate the move the
// chart already measures, and would let one fact count as two agreeing sources.
const GOOD = [
  /\bupgrade[sd]?\b/i, /\b(raises?|raised|lifts?|lifted|hikes?|boosts?)\b.*\b(price target|pt|guidance|outlook|forecast|dividend)\b/i,
  /\b(beats?|tops?|exceeds?)\b.*\b(estimates?|expectations?|eps|revenue|sales|consensus)\b/i,
  /\b(wins?|awarded|secures?|lands?)\b.*\b(contract|order|deal|approval)\b/i,
  /\b(buyback|share repurchase)\b/i, /\b(fda|regulators?)\b.*\b(approves?|approved|clears?)\b/i,
];
const BAD = [
  /\bdowngrade[sd]?\b/i, /\b(cuts?|lowers?|lowered|slashe[sd]|trims?|reduces?)\b.*\b(price target|pt|guidance|outlook|forecast|dividend)\b/i,
  /\b(misses|missed|falls? short)\b.*\b(estimates?|expectations?|eps|revenue|sales|consensus)\b/i,
  /\b(lawsuit|sued|sues|probe|investigation|subpoena|antitrust|indicted|fraud)\b/i,
  /\b(recalls?|recalled|data breach|security (incidents?|breach)|export (ban|curbs?|restrictions?)|bankruptcy)\b/i,
  /\b(layoffs?|resigns?|steps down)\b/i,
];

export function headlineTone(h: string): Tone {
  const good = GOOD.some((r) => r.test(h));
  const bad = BAD.some((r) => r.test(h));
  return good === bad ? 'unclear' : good ? 'good' : 'bad';
}

/** More tickers than this and the article is a roundup, not news about our name. */
export const MAX_ARTICLE_SYMBOLS = 3;
export const newsSymbol = (s: string): string => s.replace('/', '');

export interface Evidence {
  symbol: string;
  held: 'long' | 'short';
  daily: string[];
  intraday: string[];
  news: HeldNews[];
}
export interface Reversal { level: 'alert' | 'watch'; signals: string[]; against: HeldNews[] }

/**
 * `alert` needs two agreeing sources: chart plus news, or both timeframes. One source alone is
 * `watch`: recorded, not sent. Returns null when nothing points against the position.
 */
export function assessReversal(e: Evidence): Reversal | null {
  const want: Tone = e.held === 'long' ? 'bad' : 'good';
  const against = e.news.filter((n) =>
    n.symbols.length <= MAX_ARTICLE_SYMBOLS &&
    n.symbols.map(newsSymbol).includes(newsSymbol(e.symbol)) &&
    headlineTone(n.headline) === want);
  const sources = [e.daily, e.intraday, against].filter((x) => x.length > 0).length;
  if (sources === 0) return null;
  return {
    level: sources >= 2 ? 'alert' : 'watch',
    signals: [
      ...e.daily.map((s) => `daily:${s}`), ...e.intraday.map((s) => `30min:${s}`),
      ...(against.length > 0 ? ['news'] : []),
    ].sort(),
    against,
  };
}

const ET = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
export function easternParts(d: Date): { date: string; minutes: number } {
  const p = Object.fromEntries(ET.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p['year']}-${p['month']}-${p['day']}`, minutes: Number(p['hour']) * 60 + Number(p['minute']) };
}
/** A 30-minute bar starting in the regular session; extended-hours bars are thin and mislead. */
export const isRegularSession = (d: Date): boolean => {
  const { minutes } = easternParts(d);
  return minutes >= 570 && minutes < 960;
};
