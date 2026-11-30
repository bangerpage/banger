import { describe, expect, it } from "vitest";
import { isLit, litNeeded, parseLit } from "./lit.js";

describe("parseLit", () => {
  it("AC-LIT-1 accepts n and n-m", () => {
    expect(parseLit("2")).toEqual({ from: 2, to: Infinity });
    expect(parseLit("2-3")).toEqual({ from: 2, to: 3 });
    expect(parseLit(" 2-3 ")).toEqual({ from: 2, to: 3 });
    expect(parseLit("0-2")).toEqual({ from: 0, to: 2 });
    expect(parseLit("999")).toEqual({ from: 999, to: Infinity });
  });

  it("AC-LIT-6 rejects everything else", () => {
    for (const v of ["2-1", "1000", "-1", "a", "2-", "", "1-1000", "+1", "1.5"]) expect(parseLit(v)).toBeNull();
    expect(parseLit(null)).toBeNull();
  });
});

describe("isLit", () => {
  it("AC-LIT-1 includes both ends of the range", () => {
    const open = parseLit("2")!;
    expect([1, 2, 5].map((s) => isLit(open, s))).toEqual([false, true, true]);
    const closed = parseLit("2-3")!;
    expect([1, 2, 3, 4].map((s) => isLit(closed, s))).toEqual([false, true, true, false]);
    expect(isLit(parseLit("0-1")!, 0)).toBe(true);
  });
});

describe("litNeeded", () => {
  it("AC-LIT-4 is n for n and m for n-m", () => {
    expect(litNeeded(parseLit("2")!)).toBe(2);
    expect(litNeeded(parseLit("2-3")!)).toBe(3);
    expect(litNeeded(parseLit("0-2")!)).toBe(2);
  });
});
