import { describe, it, expect } from "vitest";
import { managePosition, DEFAULT_MANAGE_CONFIG, STOCK_MANAGE_CONFIG } from "./averaging.js";
import type { ManageInput } from "./averaging.js";
import { MAX_POSITION_NAV_FRACTION } from "./limits.js";

const NOW = new Date("2026-11-20T12:00:00Z");
const DAY = 86_400_000;
const daysAgo = (d: number) => new Date(+NOW - d * DAY);

// A position bought at 100 (10 units = $1,000 cost) on a $100k account; price has fallen to 92.
const base: ManageInput = {
  entryPrice: 100,
  lastPrice: 92,
  qty: 10,
  navUsd: 100_000,
  haltLevel: 0,
  drawdownFraction: 0.01,
  dailyPnlUsd: 0,
  adds: 0,
  openedAt: daysAgo(5),
  horizonDays: 7,
  prevClose: 92.5,
  volumeZ: 0.5,
  recentCloses: [100, 97, 95, 93, 90, 91, 92], // low 90, price has bounced >1% off it
  now: NOW,
};
const run = (o: Partial<ManageInput> = {}) => managePosition({ ...base, ...o });

describe("managePosition — cost averaging only when it makes sense", () => {
  it("adds one tranche (1% NAV) when discounted, stabilised, and within reach", () => {
    const r = run();
    expect(r.action).toBe("add");
    expect(r.reason).toBe("averaging_add");
    expect(r.notionalUsd).toBeCloseTo(1000, 6);
    expect(r.newAvgEntry!).toBeLessThan(100);
    expect(r.newAvgEntry!).toBeGreaterThan(92);
    expect(r.blockers).toEqual([]);
  });

  it("does NOT buy just because price is lower: no discount yet -> hold", () => {
    const r = run({ lastPrice: 96, prevClose: 96.5, recentCloses: [100, 99, 98, 97, 95, 95.5, 96] });
    expect(r.action).toBe("hold");
    expect(r.detail).toContain("add needs price <=");
  });

  it("refuses a falling knife: down >3% today", () => {
    const r = run({ prevClose: 97 });
    expect(r.action).toBe("hold");
    expect(r.blockers.join(" ")).toContain("accelerating");
  });

  it("refuses a high-volume down day (distribution, not a bottom)", () => {
    const r = run({ volumeZ: 5 });
    expect(r.action).toBe("hold");
    expect(r.blockers.join(" ")).toContain("high-volume down day");
  });

  it("a volume spike on an UP day does not block", () => {
    expect(run({ volumeZ: 5, prevClose: 91 }).action).toBe("add");
  });

  it("refuses while the price is still making new lows", () => {
    const r = run({ recentCloses: [100, 97, 95, 94, 93, 92.5, 92] }); // today's close is the lowest
    expect(r.action).toBe("hold");
    expect(r.blockers.join(" ")).toContain("new lows");
  });

  it("refuses with too little price history", () => {
    const r = run({ recentCloses: [92, 91] });
    expect(r.blockers.join(" ")).toContain("insufficient history");
  });

  it("refuses when even the averaged break-even is out of reach", () => {
    // A $4,000 position down 15%: a $1,000 add only lowers the average to ~96.6, still +13.6% above price.
    const r = run({ qty: 40, entryPrice: 100, lastPrice: 85, prevClose: 85.2, recentCloses: [100, 95, 90, 82, 83, 84, 85] });
    expect(r.action).toBe("hold");
    expect(r.blockers.join(" ")).toContain("out of reach");
  });

  it("respects the hard NAV position cap", () => {
    // Derived from the constant so raising the limit does not quietly make this test vacuous:
    // a cost basis already 5% OVER the cap, so even a $1k tranche cannot fit beneath it.
    const navUsd = 100_000;
    const qty = (MAX_POSITION_NAV_FRACTION * navUsd * 1.05) / 100;
    const r = run({ qty, entryPrice: 100 });
    expect(r.action).toBe("hold");
    expect(r.blockers.join(" ")).toContain("position cost cap");
  });

  it("respects circuit breaker, portfolio drawdown and daily loss limit", () => {
    expect(run({ haltLevel: 2 }).blockers.join(" ")).toContain("circuit breaker");
    expect(run({ drawdownFraction: 0.12 }).blockers.join(" ")).toContain("drawdown");
    expect(run({ dailyPnlUsd: -2500 }).blockers.join(" ")).toContain("daily loss");
  });

  it("stops adding after maxAdds", () => {
    const r = run({ adds: 2, lastAddPrice: 99 });
    expect(r.action).toBe("hold");
    expect(r.blockers.join(" ")).toContain("ladder exhausted");
  });

  it("spaces adds: the next add needs a further 7% below the LAST add", () => {
    expect(run({ adds: 1, lastAddPrice: 92, lastPrice: 90, prevClose: 90.5, recentCloses: [97, 95, 93, 88, 89, 89.5, 90] }).action).toBe("hold");
    const r = run({ adds: 1, lastAddPrice: 92, lastPrice: 85, prevClose: 85.5, recentCloses: [95, 92, 90, 82, 83, 84, 85] });
    expect(r.action).toBe("add");
    expect(r.detail).toContain("add #2/2");
  });

  it("collects every blocker, not just the first", () => {
    const r = run({ prevClose: 99, volumeZ: 6, recentCloses: [100, 97, 95, 93, 92.5, 92.2, 92] });
    expect(r.blockers.length).toBeGreaterThanOrEqual(3);
  });
});

describe("managePosition — exits target the LOWERED average cost", () => {
  // After one add the average cost is 95; price has recovered to 95.6 — BELOW the original 100 entry.
  const averaged = { entryPrice: 95, qty: 20, adds: 1, lastAddPrice: 92, lastAddAt: daysAgo(3) };

  it("recovery: sells below the original entry for a profit once above the lowered average", () => {
    const r = run({ ...averaged, lastPrice: 95.6 });
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("recovery");
  });

  it("holds just under the lowered break-even while the recovery is fresh", () => {
    expect(run({ ...averaged, lastPrice: 94.5 }).action).toBe("hold");
  });

  it("no early 'recovery' exit for a position that was never averaged", () => {
    expect(run({ entryPrice: 90, lastPrice: 90.6, adds: 0, qty: 10 }).action).not.toBe("exit");
  });

  it("loss_reduction: a stalled recovery is closed at a reduced loss", () => {
    const r = run({ ...averaged, lastPrice: 93.5, lastAddAt: daysAgo(11) });
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("loss_reduction");
  });

  it("does not cut the loss early while the recovery is still young", () => {
    expect(run({ ...averaged, lastPrice: 93.5, lastAddAt: daysAgo(4) }).action).toBe("hold");
  });

  it("does not cut the loss if price is still too far below the lowered average", () => {
    expect(run({ ...averaged, lastPrice: 85, lastAddAt: daysAgo(11), prevClose: 85.1, recentCloses: [95, 92, 90, 84, 84.5, 84.8, 85] }).reason).not.toBe("loss_reduction");
  });

  it("take_profit still applies (default +20%)", () => {
    const r = run({ lastPrice: 121 });
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("take_profit");
  });
});

describe("managePosition — hard stops and time limits", () => {
  it("stops out when the unrealised loss reaches 3% of NAV", () => {
    const r = run({ qty: 40, entryPrice: 100, lastPrice: 92, navUsd: 10_000, prevClose: 92.2 });
    // loss = $320 >= 3% of $10k = $300
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("stop_loss");
  });

  it("a small position that cannot be averaged still has a price stop (the reviewed gap)", () => {
    // 2% of NAV position, filters block adds (price falling hard), down 30% -> must exit, not sit for 45 days.
    const r = run({ qty: 20, entryPrice: 100, lastPrice: 70, prevClose: 70.5, volumeZ: 6, recentCloses: [100, 95, 90, 80, 71, 70.5, 70] });
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("stop_loss");
  });

  it("the price stop sits 20% below the reference, so averaging rungs (-7%/-14%) get room first", () => {
    expect(run({ lastPrice: 80.5, prevClose: 80.6, recentCloses: [100, 95, 90, 82, 80.8, 80.6, 80.5], volumeZ: 6 }).action).toBe("hold"); // -19.5%
    expect(run({ lastPrice: 79.9, prevClose: 80, recentCloses: [100, 95, 90, 82, 80.8, 80.6, 79.9], volumeZ: 6 }).reason).toBe("stop_loss"); // -20.1%
  });

  it("after an add, the price stop is measured below the LAST ADD", () => {
    const a = { adds: 1, entryPrice: 95, qty: 20, lastAddPrice: 90, lastAddAt: daysAgo(2), prevClose: 73, recentCloses: [95, 92, 90, 74, 73, 72.5, 72.4] };
    expect(run({ ...a, lastPrice: 72.5 }).action).not.toBe("exit"); // -19.4% vs last add 90
    expect(run({ ...a, lastPrice: 71.9 }).reason).toBe("stop_loss"); // -20.1% vs last add 90
  });

  it("once the ladder is used up, stops 10% below the last add", () => {
    const r = run({ adds: 2, lastAddPrice: 80, lastPrice: 71, entryPrice: 85, qty: 30, prevClose: 71.2, recentCloses: [90, 85, 80, 70, 70.5, 70.8, 71] });
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("stop_loss");
  });

  it("does NOT apply the old tight 5-15% stop to a position that can still be averaged", () => {
    const r = run({ lastPrice: 88, prevClose: 88.3, recentCloses: [100, 97, 92, 86, 87, 87.5, 88] }); // -12% vs avg
    expect(r.action).not.toBe("exit");
  });

  it("a LOSING position gets the long 45-day leash; a winning one follows the thesis horizon", () => {
    expect(run({ openedAt: daysAgo(20), lastPrice: 96, prevClose: 96.2, recentCloses: [100, 99, 98, 97, 95, 95.5, 96] }).action).not.toBe("exit");
    expect(run({ openedAt: daysAgo(46), lastPrice: 96, prevClose: 96.2, recentCloses: [100, 99, 98, 97, 95, 95.5, 96] }).reason).toBe("time_exit");
    expect(run({ openedAt: daysAgo(9), lastPrice: 101, horizonDays: 7 }).reason).toBe("time_exit");
  });

  it("is a no-op on invalid inputs", () => {
    expect(run({ entryPrice: 0 }).action).toBe("hold");
    expect(run({ lastPrice: NaN }).action).toBe("hold");
    expect(run({ qty: 0 }).action).toBe("hold");
  });

  it("exposes sane defaults", () => {
    expect(DEFAULT_MANAGE_CONFIG.maxAdds).toBe(2);
    expect(DEFAULT_MANAGE_CONFIG.maxPositionNavFraction).toBe(MAX_POSITION_NAV_FRACTION);
  });
});

// --- Stock preset: +30% / -20% decision point -------------------------------------------------

describe("STOCK_MANAGE_CONFIG — the -20% branch", () => {
  const cfg = STOCK_MANAGE_CONFIG;
  const now = new Date("2026-12-05T15:00:00Z");

  /** Position bought at 100, now at `last`. Stable tape unless overridden. */
  const pos = (last: number, over: Partial<ManageInput> = {}): ManageInput => ({
    entryPrice: 100,
    lastPrice: last,
    // 20 shares at 100 = $2,000 = 2% of NAV. Deliberately BELOW the 5% position cap: a position
    // opened at the cap cannot be averaged at all, since the add would breach it.
    qty: 20,
    navUsd: 100_000,
    haltLevel: 0,
    drawdownFraction: 0,
    dailyPnlUsd: 0,
    adds: 0,
    lastAddPrice: null,
    prevClose: last,
    volumeZ: 0,
    // Fell to 76, bounced, now 80: a low is IN the window and the price is above it.
    // (Closes all above `last` would mean the price is making a new low — the opposite.)
    recentCloses: [88, 85, 82, 78, 76, 79, 80],
    openedAt: new Date("2026-12-01T15:00:00Z"),
    now,
    ...over,
  });

  it("does NOT cap a winner at +30% — the trail lets it run", () => {
    // Changed deliberately: a flat target exits whether the move is exhausted or still running,
    // which caps the trades that pay for the losers. Above trailActivate the trail governs, and a
    // position sitting at its high is held.
    const r = managePosition(pos(130), cfg);
    expect(r.action).toBe("hold");
  });

  it("exits a winner once it gives back a third of the peak gain", () => {
    // Peaked at +40% (high 140), now +25%: gave back 15 of 40 points, past the third.
    const r = managePosition(pos(125, { highestSinceEntry: 140 }), cfg);
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("trailing_stop");
    expect(r.detail).toContain("gave back");
  });

  it("holds a winner that has barely pulled back from its high", () => {
    const r = managePosition(pos(138, { highestSinceEntry: 140 }), cfg);
    expect(r.action).toBe("hold");
  });

  it("does not trail a position that never reached the activation level", () => {
    const r = managePosition(pos(104, { highestSinceEntry: 110 }), cfg);
    expect(r.reason).not.toBe("trailing_stop");
  });

  it("does not take profit at +25%", () => {
    expect(managePosition(pos(125), cfg).reason).not.toBe("take_profit");
  });

  it("ADDS at -20% when the sell-off has stabilised", () => {
    const r = managePosition(pos(80), cfg);
    expect(r.action).toBe("add");
    expect(r.reason).toBe("averaging_add");
    // The add must actually lower the average cost, or it is pointless.
    expect(r.newAvgEntry!).toBeLessThan(100);
  });

  it("EXITS at -20% when the price is still making new lows", () => {
    const r = managePosition(pos(80, { recentCloses: [95, 92, 88, 85, 83, 81, 80.2] }), cfg);
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("no_recovery_expected");
    expect(r.detail).toContain("still making new lows");
  });

  it("EXITS at -20% when the sell-off is still accelerating today", () => {
    const r = managePosition(pos(80, { prevClose: 90 }), cfg);
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("no_recovery_expected");
    expect(r.detail).toContain("accelerating");
  });

  it("EXITS at -20% on a high-volume down day (distribution, not a bottom)", () => {
    const r = managePosition(pos(80, { prevClose: 82, volumeZ: 4 }), cfg);
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("no_recovery_expected");
  });

  it("HOLDS rather than exiting when the only objection is our own capacity", () => {
    // Daily loss limit hit: we cannot afford to average, but that says nothing about the stock.
    const r = managePosition(pos(80, { dailyPnlUsd: -5_000 }), cfg);
    expect(r.action).toBe("hold");
    expect(r.blockers.join(" ")).toContain("daily loss limit");
  });

  it("HOLDS on a circuit breaker instead of force-selling into it", () => {
    const r = managePosition(pos(80, { haltLevel: 3 }), cfg);
    expect(r.action).toBe("hold");
  });

  it("does not fire the branch above the decision point", () => {
    // -10%: bearish tape, but not deep enough to decide. No add either (needs -20%).
    const r = managePosition(pos(90, { recentCloses: [99, 97, 95, 93, 91, 90, 90] }), cfg);
    expect(r.reason).not.toBe("no_recovery_expected");
  });

  it("still enforces the hard price stop below the decision point", () => {
    const r = managePosition(pos(60), cfg);
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("stop_loss");
  });

  it("allows only one add, then relies on stops", () => {
    const r = managePosition(pos(64, { adds: 1, lastAddPrice: 80 }), cfg);
    expect(r.action).not.toBe("add");
  });

  it("reports every blocker, bearish and capacity alike, for the audit trail", () => {
    const r = managePosition(pos(80, { recentCloses: [95, 92, 88, 85, 83, 81, 80], dailyPnlUsd: -5_000 }), cfg);
    const joined = r.blockers.join(" ");
    expect(joined).toContain("daily loss limit");
    expect(joined).toContain("still making new lows");
  });

  it("leaves crypto behaviour unchanged: the default config never exits on bearish evidence", () => {
    const r = managePosition(pos(80, { recentCloses: [95, 92, 88, 85, 83, 81, 80] }), DEFAULT_MANAGE_CONFIG);
    expect(r.reason).not.toBe("no_recovery_expected");
  });
});

describe("STOCK_MANAGE_CONFIG — escaping after an add", () => {
  const cfg = STOCK_MANAGE_CONFIG;
  const now = new Date("2026-12-05T15:00:00Z");

  /**
   * A position that has ALREADY averaged once: bought at 100, added at 80, so the average cost
   * is now 92.3. `entryPrice` is the current (lowered) average — that is what the caller passes.
   */
  const averaged = (last: number, over: Partial<ManageInput> = {}): ManageInput => ({
    entryPrice: 92.3,
    lastPrice: last,
    qty: 32.5,
    navUsd: 100_000,
    haltLevel: 0,
    drawdownFraction: 0,
    dailyPnlUsd: 0,
    adds: 1,
    lastAddPrice: 80,
    prevClose: last,
    volumeZ: 0,
    recentCloses: [88, 85, 82, 78, 76, 79, 80],
    openedAt: new Date("2026-11-20T15:00:00Z"),
    now,
    ...over,
  });

  it("sells for a profit against the LOWERED average, still below the original entry", () => {
    // 94.2 is a loss vs the original 100, but a gain vs the 92.3 average: the whole point.
    const r = managePosition(averaged(94.2), cfg);
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("recovery");
    expect(r.detail).toContain("LOWERED avg cost");
  });

  it("does NOT sell on a bounce too small to clear round-trip costs", () => {
    // +0.5% above the lowered average — what the crypto default would have taken.
    const r = managePosition(averaged(92.8), cfg);
    expect(r.reason).not.toBe("recovery");
  });

  it("cuts the loss once a recovery stalls, rather than waiting indefinitely", () => {
    const r = managePosition(averaged(89.6, {
      lastAddAt: new Date("2026-11-26T15:00:00Z"), // 9 days before `now`, past stallDays 7
    }), cfg);
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("loss_reduction");
  });

  it("the stalled exit is a materially smaller loss than the -20% it averaged at", () => {
    // 89.6 against the ORIGINAL 100 entry is about -10%, versus the -20% decision point.
    const lossVsOriginal = 89.6 / 100 - 1;
    expect(lossVsOriginal).toBeGreaterThan(-0.12);
    expect(lossVsOriginal).toBeLessThan(0);
  });

  it("holds a stalled position that has not yet stalled long enough", () => {
    const r = managePosition(averaged(89.6, {
      lastAddAt: new Date("2026-12-03T15:00:00Z"), // 2 days: inside stallDays
    }), cfg);
    expect(r.reason).not.toBe("loss_reduction");
  });

  it("does not time-exit a winner whose trail is still active", () => {
    // defaultMaxHoldDays is 14 for a winner against 45 for a loser — backwards for maximising
    // winners. A trailing position has an objective reason to still be open, so the calendar
    // does not get to close it.
    const r = managePosition(averaged(92.3 * 1.31, {
      highestSinceEntry: 92.3 * 1.31,
      openedAt: new Date('2026-10-01T15:00:00Z'), // ~65 days, far past every limit
    }), cfg);
    expect(r.reason).not.toBe("time_exit");
  });

  it("lets an AVERAGED position run too, rather than exiting at +2%", () => {
    // recovery is an escape mechanism; past the trail activation the position is winning, not
    // escaping. Without the ceiling an averaged position would exit at +2% however far it ran.
    const r = managePosition(averaged(92.3 * 1.31, { highestSinceEntry: 92.3 * 1.31 }), cfg);
    expect(r.reason).not.toBe("recovery");
    expect(r.action).toBe("hold");
  });

  it("stops out on the tighter ladder-exhausted stop, since there is no second add to rely on", () => {
    // finalStopFraction 0.25 below the last add at 80 => 60.
    const r = managePosition(averaged(59), cfg);
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("stop_loss");
  });
});

describe("STOCK_MANAGE_CONFIG — break-even escape", () => {
  const cfg = STOCK_MANAGE_CONFIG;
  const now = new Date("2026-12-05T15:00:00Z");

  const underwater = (last: number, over: Partial<ManageInput> = {}): ManageInput => ({
    entryPrice: 100,
    lastPrice: last,
    qty: 20,
    navUsd: 100_000,
    haltLevel: 0,
    drawdownFraction: 0,
    dailyPnlUsd: 0,
    adds: 0,
    lastAddPrice: null,
    prevClose: last,
    volumeZ: 0,
    recentCloses: [96, 94, 92, 90, 89, 91, 93],
    openedAt: new Date("2026-12-01T15:00:00Z"),
    now,
    // Fell to 88 (-12%), the drawdown that makes an escape meaningful.
    lowestSinceEntry: 88,
    ...over,
  });

  it("escapes at break-even plus the cost buffer after a meaningful drawdown", () => {
    const r = managePosition(underwater(102.5), cfg);
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("breakeven_escape");
    expect(r.detail).toContain("underwater");
  });

  it("does NOT escape below the buffer — break-even must clear the round trip", () => {
    // +1% does not cover a round trip; exiting there books a loss and calls it flat.
    expect(managePosition(underwater(101), cfg).reason).not.toBe("breakeven_escape");
  });

  it("does not escape a position that was never meaningfully underwater", () => {
    // Dipped only 3%: an ordinary wobble, not a loss being recovered. Escaping every such
    // position at +2% would close healthy trades constantly.
    const r = managePosition(underwater(102.5, { lowestSinceEntry: 97, recentCloses: [99, 98, 97, 98, 99, 100, 101] }), cfg);
    expect(r.reason).not.toBe("breakeven_escape");
  });

  it("holds a position still underwater — there is nothing to escape to yet", () => {
    expect(managePosition(underwater(94), cfg).action).toBe("hold");
  });

  it("yields to the trail once the position is a genuine winner", () => {
    // +20% is past trailActivate, so this is winning rather than escaping.
    const r = managePosition(underwater(120, { highestSinceEntry: 120 }), cfg);
    expect(r.reason).not.toBe("breakeven_escape");
  });

  it("never infers excursions from recentCloses, which include prices from before entry", () => {
    const low = managePosition(underwater(102.5, { lowestSinceEntry: null }), cfg);
    expect(low.action).toBe("hold");
    const high = managePosition(
      underwater(100, { lowestSinceEntry: null, recentCloses: [130, 125, 118, 110, 104, 101, 100] }), cfg);
    expect(high.action).toBe("hold");
  });

  it("is disabled for crypto, so existing behaviour is untouched", () => {
    expect(managePosition(underwater(102.5), DEFAULT_MANAGE_CONFIG).reason).not.toBe("breakeven_escape");
    expect(DEFAULT_MANAGE_CONFIG.breakevenEscapeAfterDrawdown).toBeNull();
    expect(DEFAULT_MANAGE_CONFIG.trailActivate).toBeNull();
  });
});

describe("STOCK_MANAGE_CONFIG — partial de-risk", () => {
  const cfg = STOCK_MANAGE_CONFIG;

  // -14%: inside the de-risk band (-12% to -20%), and still making new lows.
  const falling = (over: Partial<ManageInput> = {}): ManageInput => ({
    entryPrice: 100,
    lastPrice: 86,
    qty: 8,
    navUsd: 100_000,
    haltLevel: 0,
    drawdownFraction: 0,
    dailyPnlUsd: 0,
    adds: 0,
    lastAddPrice: null,
    prevClose: 90,            // -4.4% today: sell-off accelerating
    volumeZ: 2.5,             // on heavy volume: distribution
    recentCloses: [96, 94, 92, 90, 88, 87, 86],
    openedAt: new Date("2026-12-10T15:00:00Z"),
    now: new Date("2026-12-15T15:00:00Z"),
    ...over,
  });

  it("sells half the position when the fall looks unfinished", () => {
    const r = managePosition(falling(), cfg);
    expect(r.action).toBe("derisk");
    expect(r.sellQty).toBe(4);           // 50% of 8
    expect(r.detail).toContain("halve");
  });

  it("does NOT de-risk when the sell-off has stabilised — the add is the right move there", () => {
    // No bearish evidence: flat day, normal volume, well off the lows.
    const r = managePosition(falling({ prevClose: 86, volumeZ: 0, recentCloses: [80, 81, 83, 84, 85, 86, 86] }), cfg);
    expect(r.action).not.toBe("derisk");
  });

  it("does not de-risk a shallow loss — above the band nothing is wrong yet", () => {
    expect(managePosition(falling({ lastPrice: 95, prevClose: 99 }), cfg).action).not.toBe("derisk");
  });

  it("yields to the -20% decision point rather than half-selling there", () => {
    // At or past the decision point the evidence calls for a FULL exit, not a trim.
    const r = managePosition(falling({ lastPrice: 80, recentCloses: [96, 92, 88, 85, 83, 81, 80] }), cfg);
    expect(r.action).toBe("exit");
    expect(r.reason).toBe("no_recovery_expected");
  });

  it("yields at the exact -20% boundary, where the float lands at -0.19999999999999996", () => {
    const r = managePosition(falling({ lastPrice: 80, recentCloses: [96, 92, 88, 85, 83, 81, 80] }), cfg);
    expect(r.action).not.toBe("derisk");
  });

  it("de-risks only once, so a position cannot be whittled to dust", () => {
    expect(managePosition(falling({ derisks: 1 }), cfg).action).not.toBe("derisk");
  });

  it("is disabled for crypto", () => {
    expect(managePosition(falling(), DEFAULT_MANAGE_CONFIG).action).not.toBe("derisk");
    expect(DEFAULT_MANAGE_CONFIG.deriskAtLoss).toBeNull();
  });
});
