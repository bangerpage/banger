import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  packRoadmapRows,
  parseRoadmapAxis,
  parseRoadmapRange,
  resolveRoadmapWindow,
  roadmapHalfOrLess,
  roadmapRetains,
  roadmapSlides,
  roadmapTickInterval,
  roadmapTicks,
  roadmapUnitCount,
  type RoadmapAxis,
  type RoadmapRange,
} from "./roadmap-model.js";

const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 86_400_000;
const axis = (from: string, to: string): RoadmapAxis => {
  const parsed = parseRoadmapAxis(from, to);
  if (!parsed) throw new Error(`no axis for ${from}..${to}`);
  return parsed;
};
const none = new Map<string, RoadmapRange>();

describe("roadmap model", () => {
  it("parses inclusive units and intersects windows", () => {
    expect(parseRoadmapAxis("2027", "2027")).toEqual({ kind: "number", range: { start: 2027, end: 2028 } });
    expect(parseRoadmapAxis("2027-01", "2027-12")).toEqual({ kind: "date", range: { start: day(2027, 1, 1), end: day(2028, 1, 1) } });
    expect(parseRoadmapAxis(" 2027 ", "2027-Q2")).toEqual({ kind: "date", range: { start: day(2027, 1, 1), end: day(2027, 7, 1) } });
    expect(parseRoadmapAxis("2027-Q4", "2027-Q4")?.range).toEqual({ start: day(2027, 10, 1), end: day(2028, 1, 1) });
    expect(parseRoadmapAxis("2028-02-29", "2028-02-29")?.range).toEqual({ start: day(2028, 2, 29), end: day(2028, 3, 1) });
    expect(parseRoadmapAxis("2027-02-29", "2027-03")).toBeNull();
    expect(parseRoadmapAxis("2027-13", "2027-12")).toBeNull();
    expect(parseRoadmapAxis("2027-1", "2027-12")).toBeNull();
    expect(parseRoadmapAxis("0000-01", "2027-12")).toBeNull();
    expect(parseRoadmapAxis("2027-Q1-01", "2027-12")).toBeNull();
    expect(parseRoadmapAxis("9999-12", "9999-12")?.range.end).toBe(day(9999, 12, 1) + 31);
    expect(parseRoadmapAxis("-3", "4")).toEqual({ kind: "number", range: { start: -3, end: 5 } });
    expect(parseRoadmapAxis("1", "1")).toEqual({ kind: "number", range: { start: 1, end: 2 } });
    expect(parseRoadmapAxis("1.5", "4")).toBeNull();
    expect(parseRoadmapAxis("5", "4")).toBeNull();
    expect(parseRoadmapAxis("2027-03", "2027-02")).toBeNull();
    expect(parseRoadmapAxis(null, "4")).toBeNull();
    expect(parseRoadmapAxis("0", String(Number.MAX_SAFE_INTEGER))).toBeNull();
    expect(parseRoadmapAxis(String(-Number.MAX_SAFE_INTEGER), "0")).toBeNull();
    expect(parseRoadmapRange("number", "1", "4")).toEqual({ start: 1, end: 5 });
    expect(parseRoadmapRange("date", "2027", "2027-01-15")).toEqual({ start: day(2027, 1, 1), end: day(2027, 1, 16) });
    // The same in every time zone: dates are UTC day numbers, never local times.
    expect(parseRoadmapRange("date", "2027-03-31", "2027-03-31")).toEqual({ start: day(2027, 3, 31), end: day(2027, 4, 1) });

    const year = axis("2027-01", "2027-12");
    const periods = new Map([["build", { start: day(2027, 4, 1), end: day(2027, 7, 1) }]]);
    expect(resolveRoadmapWindow(year, undefined, periods)).toEqual({ range: year.range });
    expect(resolveRoadmapWindow(year, " 2027-Q2 / 2027-Q3 ", periods)).toEqual({ range: { start: day(2027, 4, 1), end: day(2027, 10, 1) } });
    expect(resolveRoadmapWindow(year, "build", periods)).toEqual({ range: periods.get("build") });
    expect(resolveRoadmapWindow(year, "missing", periods)).toEqual({ range: year.range, issue: "unknown-period" });
    expect(resolveRoadmapWindow(year, "", periods)).toEqual({ range: year.range, issue: "invalid" });
    expect(resolveRoadmapWindow(year, "2027-Q3/2027-Q1", periods)).toEqual({ range: year.range, issue: "invalid" });
    expect(resolveRoadmapWindow(year, "2027-02-30", periods)).toEqual({ range: year.range, issue: "invalid" });
    expect(resolveRoadmapWindow(year, "a/b", periods)).toEqual({ range: year.range, issue: "invalid" });
    expect(resolveRoadmapWindow(year, "2027-01/build", periods)).toEqual({ range: year.range, issue: "invalid" });
    expect(resolveRoadmapWindow(year, "2029", periods)).toEqual({ range: year.range, issue: "outside" });
    expect(resolveRoadmapWindow(year, "2027-12/2028-02", periods)).toEqual({
      range: { start: day(2027, 12, 1), end: day(2028, 1, 1) },
      issue: "clipped",
    });
    const weeks = axis("1", "10");
    expect(resolveRoadmapWindow(weeks, "8/12", none)).toEqual({ range: { start: 8, end: 11 }, issue: "clipped" });
    expect(resolveRoadmapWindow(weeks, "11", none)).toEqual({ range: weeks.range, issue: "outside" });
    expect(resolveRoadmapWindow(weeks, "3/3", none)).toEqual({ range: { start: 3, end: 4 } });
    expect(resolveRoadmapWindow(weeks, "1.5", none)).toEqual({ range: weeks.range, issue: "invalid" });
    expect(resolveRoadmapWindow(weeks, "+3", none)).toEqual({ range: weeks.range, issue: "invalid" });
    // Adjacent windows touch without sharing a unit.
    expect(resolveRoadmapWindow(weeks, "1/4", none).range.end).toBe(resolveRoadmapWindow(weeks, "5/9", none).range.start);
  });

  it("packs overlapping plans in stable rows independent of the window", () => {
    const r = (pairs: [number, number][]) => pairs.map(([start, end]) => ({ start, end }));
    expect(packRoadmapRows(r([[0, 2], [1, 3], [3, 5], [4, 6], [6, 8], [7, 10]]))).toEqual([0, 1, 0, 1, 0, 1]);
    expect(packRoadmapRows(r([[3, 5], [4, 6], [6, 7], [7, 9], [8, 10]]))).toEqual([0, 1, 0, 0, 1]);
    expect(packRoadmapRows(r([[0, 3], [2, 4], [4, 6], [5, 7], [7, 9], [8, 10]]))).toEqual([0, 1, 0, 1, 0, 1]);
    // Input order breaks ties of the same start; a range that starts where another ends reuses its row.
    expect(packRoadmapRows(r([[0, 1], [0, 1], [1, 2]]))).toEqual([0, 1, 0]);
    expect(packRoadmapRows(r([[5, 6], [0, 10], [0, 3]]))).toEqual([1, 0, 1]);
    expect(packRoadmapRows([])).toEqual([]);
  });

  it("decides half of the range by days or whole months", () => {
    const y2027 = axis("2027-01", "2027-12");
    const w = (raw: string) => resolveRoadmapWindow(y2027, raw, none).range;
    expect(roadmapHalfOrLess(y2027, w("2027-Q2/2027-Q3"))).toBe(true);
    expect(roadmapHalfOrLess(y2027, w("2027-Q3/2027-Q4"))).toBe(true);
    expect(roadmapHalfOrLess(y2027, w("2027-07-01/2027-12-30"))).toBe(true);
    expect(roadmapHalfOrLess(y2027, w("2027-07-02/2027-12-31"))).toBe(true);
    expect(roadmapHalfOrLess(y2027, w("2027-06-30/2027-12-31"))).toBe(false);
    expect(roadmapHalfOrLess(y2027, w("2027-Q1/2027-Q3"))).toBe(false);
    const y2028 = axis("2028-01", "2028-12");
    expect(roadmapHalfOrLess(y2028, resolveRoadmapWindow(y2028, "2028-Q2/2028-Q3", none).range)).toBe(true);
    // An axis that does not start on a month start counts days only.
    const odd = axis("2027-01-02", "2028-01-01");
    expect(roadmapHalfOrLess(odd, resolveRoadmapWindow(odd, "2027-07-02/2027-12-31", none).range)).toBe(false);
    expect(roadmapHalfOrLess(odd, resolveRoadmapWindow(odd, "2027-07-04/2027-12-31", none).range)).toBe(true);
    const weeks = axis("1", "12");
    expect(roadmapHalfOrLess(weeks, { start: 1, end: 7 })).toBe(true);
    expect(roadmapHalfOrLess(weeks, { start: 1, end: 8 })).toBe(false);
  });

  it("bounds tick generation for long date and integer axes", () => {
    const huge = axis("0", "999999999");
    expect(roadmapUnitCount(huge, huge.range, "number")).toBe(1_000_000_000);
    expect(roadmapRetains(huge, "number")).toBe(false);
    const ticks = roadmapTicks(huge, huge.range, "number", 1488);
    expect(ticks.length).toBeLessThanOrEqual(17);
    expect(ticks[0].start).toBe(0);
    expect(roadmapTicks(huge, { start: 500, end: 501 }, "number", 1488)).toEqual([{ start: 500, end: 501 }]);
    expect(roadmapSlides(huge, huge.range, ["number"])).toBe(false);

    const long = axis("0001-01", "9999-12");
    const years = roadmapTicks(long, long.range, "year", 1488);
    expect(years.length).toBeLessThanOrEqual(17);
    expect(roadmapRetains(long, "month")).toBe(false);
    const months = roadmapTicks(long, long.range, "month", 1488);
    expect(months.length).toBeLessThanOrEqual(17);
    expect(roadmapTicks(long, long.range, "month", Infinity).length).toBeLessThanOrEqual(1027);

    const weeks = axis("1", "30");
    const starts = (width: number) => roadmapTicks(weeks, weeks.range, "number", width).map((t) => t.start);
    expect(starts(960)).toEqual([1, 4, 7, 10, 13, 16, 19, 22, 25, 28]);
    expect(starts(288)).toEqual([1, 11, 21]);
    // A tick that starts before the visible range is listed so the first partial unit has its tick.
    expect(roadmapTicks(weeks, { start: 6, end: 9 }, "number", 96)).toEqual([{ start: 4, end: 7 }, { start: 7, end: 10 }]);
    // The interval a window picks, listed across the whole axis, lands on the same ticks as the window's own list.
    const every = roadmapTickInterval(weeks, { start: 6, end: 9 }, "number", 96);
    expect(every).toBe(3);
    const whole = roadmapTicks(weeks, weeks.range, "number", Infinity, every).map((t) => t.start);
    expect(whole).toEqual([1, 4, 7, 10, 13, 16, 19, 22, 25, 28]);

    const y2027 = axis("2027-01", "2027-12");
    expect(roadmapTicks(y2027, y2027.range, "quarter", Infinity).map((t) => t.start)).toEqual([
      day(2027, 1, 1),
      day(2027, 4, 1),
      day(2027, 7, 1),
      day(2027, 10, 1),
    ]);
    expect(roadmapTicks(y2027, y2027.range, "month", 1488)).toHaveLength(12);
    expect(roadmapTicks(y2027, y2027.range, "month", 480).map((t) => t.start)).toEqual([
      day(2027, 1, 1),
      day(2027, 4, 1),
      day(2027, 7, 1),
      day(2027, 10, 1),
    ]);
    expect(roadmapSlides(y2027, { start: day(2027, 1, 1), end: day(2027, 4, 1) }, ["quarter", "month"])).toBe(true);
    const decades = axis("2000-01", "2030-12");
    expect(roadmapRetains(decades, "month")).toBe(false);
    expect(roadmapSlides(decades, decades.range, ["year"])).toBe(true);
    expect(roadmapSlides(decades, decades.range, ["year", "month"])).toBe(false);
  });
});

const CHILD = "BANGER_ROADMAP_TZ_CHILD";

describe.skipIf(process.env[CHILD])("roadmap model in other time zones", () => {
  it("parses the same dates under TZ=UTC and TZ=Asia/Tokyo", () => {
    const here = fileURLToPath(import.meta.url);
    const core = join(dirname(here), "../..");
    for (const tz of ["UTC", "Asia/Tokyo"]) {
      execFileSync(
        process.execPath,
        [join(core, "node_modules/vitest/vitest.mjs"), "run", here, "-t", "parses inclusive units"],
        { cwd: core, env: { ...process.env, TZ: tz, [CHILD]: "1" }, stdio: "pipe" },
      );
    }
  }, 60_000);
});
