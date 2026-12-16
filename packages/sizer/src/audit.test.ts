import { describe, it, expect } from "vitest";
import { auditPositions, GROSS_EXPOSURE_NOTE_FRACTION } from "./audit.js";
import { MAX_POSITION_NAV_FRACTION } from "./limits.js";
import type { AuditPosition } from "./audit.js";

const NAV = 100_000;
const long = (ticker: string, marketValue: number, qty = 10): AuditPosition =>
  ({ ticker, qty, marketValue });
const short = (ticker: string, marketValue: number, qty = -10): AuditPosition =>
  ({ ticker, qty, marketValue });

describe("auditPositions", () => {
  it("passes a position inside the cap", () => {
    const r = auditPositions([long("AAPL", 4_649)], NAV);
    expect(r.violations).toEqual([]);
    expect(r.notes.join(" ")).toContain("within the 10% cap");
  });

  it("flags a position over the cap", () => {
    const r = auditPositions([long("BIG", 13_744)], NAV);
    expect(r.violations).toHaveLength(1);
    expect(r.violations[0]!.violations[0]).toContain("exceeds the 10% position cap");
  });

  it("measures a SHORT by absolute exposure, not its negative market value", () => {
    // This is the bug a naive check has: a -$13,744 market value is not "less than zero
    // exposure", it is $13,744 of risk. An oversized short hides otherwise.
    const r = auditPositions([short("MSFT", -13_744, -30)], NAV);
    expect(r.violations).toHaveLength(1);
    expect(r.violations[0]).toMatchObject({ direction: "short", notionalUsd: 13_744 });
    expect(r.violations[0]!.navFraction).toBeCloseTo(0.13744, 5);
  });

  it("does not let a long and a short cancel in gross exposure", () => {
    const r = auditPositions([long("A", 20_000), short("B", -20_000, -10)], NAV);
    expect(r.grossExposureUsd).toBe(40_000);
    expect(r.grossFraction).toBeCloseTo(0.4, 6);
  });

  it("reports the real portfolio shape that prompted this", () => {
    const r = auditPositions(
      [
        long("AAPL", 4_262.83, 13),
        long("TSLA", 2_931.2, 8),
        short("MSFT", -12_690.6, -30),
        short("NVDA", -6_184.36, -52),
      ],
      98_325.56,
    );
    // MSFT at ~12.9% breaches; NVDA at ~6.3% does not.
    expect(r.violations.map((v) => v.ticker)).toEqual(["MSFT"]);
    // Ordered by size, largest exposure first — the thing to look at is at the top.
    expect(r.positions[0]!.ticker).toBe("MSFT");
  });

  it("sorts by NAV fraction so the largest exposure leads", () => {
    const r = auditPositions([long("S", 1_000), long("L", 9_000), long("M", 5_000)], NAV);
    expect(r.positions.map((p) => p.ticker)).toEqual(["L", "M", "S"]);
  });

  it("notes unusually high gross exposure", () => {
    const r = auditPositions([long("A", 30_000), long("B", 30_000)], NAV);
    expect(r.grossFraction).toBeGreaterThan(GROSS_EXPOSURE_NOTE_FRACTION);
    expect(r.notes.join(" ")).toContain("Gross exposure");
  });

  it("says the gate does not resize an open position", () => {
    // The point of the note: a violation is information, not something the gate will fix.
    const r = auditPositions([long("BIG", 20_000)], NAV);
    expect(r.notes.join(" ")).toContain("not resized by it");
  });

  it("refuses to audit against an unknown NAV rather than dividing by zero", () => {
    const r = auditPositions([long("AAPL", 5_000)], 0);
    expect(r.positions).toEqual([]);
    expect(r.notes[0]).toContain("cannot audit");
  });

  it("ignores closed or zero-value rows", () => {
    const r = auditPositions([long("GONE", 0), long("AAPL", 5_000)], NAV);
    expect(r.positions.map((p) => p.ticker)).toEqual(["AAPL"]);
  });

  it("handles an empty book without inventing a note", () => {
    const r = auditPositions([], NAV);
    expect(r.positions).toEqual([]);
    expect(r.violations).toEqual([]);
    expect(r.notes).toEqual([]);
  });

  it("audits against the shared limit, not a copy of the number", () => {
    // If MAX_POSITION_NAV_FRACTION changes, this test must follow it rather than pin 0.10.
    const justOver = NAV * MAX_POSITION_NAV_FRACTION * 1.01;
    const justUnder = NAV * MAX_POSITION_NAV_FRACTION * 0.99;
    expect(auditPositions([long("OVER", justOver)], NAV).violations).toHaveLength(1);
    expect(auditPositions([long("UNDER", justUnder)], NAV).violations).toHaveLength(0);
  });
});
