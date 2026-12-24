/** A half-open range `[start, end)`: UTC day numbers on a date axis, unit numbers on a number axis. */
export interface RoadmapRange {
  start: number;
  end: number;
}

export interface RoadmapAxis {
  kind: "date" | "number";
  range: RoadmapRange;
}

export interface RoadmapWindow {
  range: RoadmapRange;
  issue?: "invalid" | "outside" | "clipped" | "unknown-period";
}

export type RoadmapUnit = "year" | "quarter" | "month" | "number";

/** Layout px one tick needs; the track width divided by it is how many ticks fit. */
export const TICK_PX = 96;
/** Ticks of one unit kept as nodes over the whole range, so a move slides them instead of swapping them. */
export const RETAIN_LIMIT = 256;
/** A window narrower than the whole range by more than this cuts instead of sliding (the coordinates grow too large). */
export const SLIDE_RATIO = 1024;
/** Upper bound of the ticks one call enumerates, whatever the width. */
const MAX_TICKS = 1024;

const DAY_MS = 86_400_000;
const NUMBER = /^-?\d+$/;
const DATE = /^(\d{4})(?:-(?:Q([1-4])|(\d{2})(?:-(\d{2}))?))?$/;
/** Values that read as a unit, never as a period id. */
export const UNIT_START = /^[+-]?\d/;

/** The UTC day number of a date; months and days past their end roll over, which the end of a unit relies on. */
function rawDay(year: number, month: number, day: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  date.setUTCHours(0, 0, 0, 0);
  return Math.round(date.getTime() / DAY_MS);
}

/** The day number of an exact date, or null when the day does not exist in that month. */
function exactDay(year: number, month: number, day: number): number | null {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  date.setUTCHours(0, 0, 0, 0);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;
  return Math.round(date.getTime() / DAY_MS);
}

function dateParts(day: number): { year: number; month: number; date: number } {
  const d = new Date(day * DAY_MS);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth(), date: d.getUTCDate() };
}

function parseDateUnit(text: string): RoadmapRange | null {
  const m = DATE.exec(text);
  if (!m) return null;
  const year = Number(m[1]);
  if (year < 1) return null;
  if (m[2]) {
    const q = Number(m[2]);
    return { start: rawDay(year, (q - 1) * 3, 1), end: rawDay(year, q * 3, 1) };
  }
  if (m[3] === undefined) return { start: rawDay(year, 0, 1), end: rawDay(year + 1, 0, 1) };
  const month = Number(m[3]);
  if (month < 1 || month > 12) return null;
  if (m[4] === undefined) return { start: rawDay(year, month - 1, 1), end: rawDay(year, month, 1) };
  const start = exactDay(year, month - 1, Number(m[4]));
  return start === null ? null : { start, end: start + 1 };
}

function parseNumberUnit(text: string): RoadmapRange | null {
  if (!NUMBER.test(text)) return null;
  const n = Number(text) + 0;
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(n + 1)) return null;
  return { start: n, end: n + 1 };
}

function parseUnit(kind: RoadmapAxis["kind"], text: string): RoadmapRange | null {
  return kind === "date" ? parseDateUnit(text) : parseNumberUnit(text);
}

/** `from` to `to`, both ends included: the start of the `from` unit to the end of the `to` unit. */
export function parseRoadmapRange(kind: RoadmapAxis["kind"], from: string | null, to: string | null): RoadmapRange | null {
  if (from === null || to === null) return null;
  const a = parseUnit(kind, from.trim());
  const b = parseUnit(kind, to.trim());
  if (!a || !b || a.start >= b.end) return null;
  if (kind === "number" && !Number.isSafeInteger(b.end - a.start)) return null;
  return { start: a.start, end: b.end };
}

/** A number axis when both ends are integers, else a date axis; null when either end does not parse or they are reversed. */
export function parseRoadmapAxis(from: string | null, to: string | null): RoadmapAxis | null {
  if (from === null || to === null) return null;
  const kind = NUMBER.test(from.trim()) && NUMBER.test(to.trim()) ? "number" : "date";
  const range = parseRoadmapRange(kind, from, to);
  return range ? { kind, range } : null;
}

function intersect(axis: RoadmapAxis, range: RoadmapRange): RoadmapWindow {
  const start = Math.max(axis.range.start, range.start);
  const end = Math.min(axis.range.end, range.end);
  if (start >= end) return { range: axis.range, issue: "outside" };
  if (start !== range.start || end !== range.end) return { range: { start, end }, issue: "clipped" };
  return { range: { start, end } };
}

/**
 * The part of the axis a stop's `window` shows: a unit, `a/b` (both included) or a `bang-period` id. A value that starts
 * with a digit, or with `-` or `+` and a digit, is always a unit. A mistake shows the whole range, with the reason.
 */
export function resolveRoadmapWindow(
  axis: RoadmapAxis,
  raw: string | undefined,
  periods: ReadonlyMap<string, RoadmapRange>,
): RoadmapWindow {
  if (raw === undefined) return { range: axis.range };
  const text = raw.trim();
  if (text === "") return { range: axis.range, issue: "invalid" };
  if (UNIT_START.test(text)) {
    const parts = text.split("/").map((p) => p.trim());
    if (parts.length > 2) return { range: axis.range, issue: "invalid" };
    const range = parseRoadmapRange(axis.kind, parts[0], parts[1] ?? parts[0]);
    return range ? intersect(axis, range) : { range: axis.range, issue: "invalid" };
  }
  if (text.includes("/")) return { range: axis.range, issue: "invalid" };
  const period = periods.get(text);
  return period ? intersect(axis, period) : { range: axis.range, issue: "unknown-period" };
}

/** A binary min-heap ordered by `less`. */
class Heap<T> {
  private items: T[] = [];
  constructor(private readonly less: (a: T, b: T) => boolean) {}
  get size(): number {
    return this.items.length;
  }
  peek(): T | undefined {
    return this.items[0];
  }
  push(item: T): void {
    const a = this.items;
    a.push(item);
    for (let i = a.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (!this.less(a[i], a[p])) break;
      [a[i], a[p]] = [a[p], a[i]];
      i = p;
    }
  }
  pop(): T | undefined {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0 && last !== undefined) {
      a[0] = last;
      for (let i = 0; ; ) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && this.less(a[l], a[m])) m = l;
        if (r < a.length && this.less(a[r], a[m])) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * The row of each range, in input order: ranges sorted by start (then input order) take the lowest free row, and a
 * range that starts where another ends can share its row. The rows never depend on the window shown.
 */
export function packRoadmapRows(ranges: readonly RoadmapRange[]): number[] {
  const order = ranges.map((_, i) => i).sort((a, b) => ranges[a].start - ranges[b].start || a - b);
  const busy = new Heap<{ end: number; row: number }>((a, b) => a.end < b.end || (a.end === b.end && a.row < b.row));
  const free = new Heap<number>((a, b) => a < b);
  const rows = new Array<number>(ranges.length).fill(0);
  let count = 0;
  for (const i of order) {
    const { start, end } = ranges[i];
    while (busy.size > 0 && busy.peek()!.end <= start) free.push(busy.pop()!.row);
    const row = free.size > 0 ? free.pop()! : count++;
    rows[i] = row;
    busy.push({ end, row });
  }
  return rows;
}

const floorDiv = (a: number, b: number) => Math.floor(a / b);
const mod = (a: number, b: number) => ((a % b) + b) % b;

interface UnitMath {
  step: number;
  origin: number;
  floor(value: number): number;
  value(serial: number): number;
}

function unitMath(axis: RoadmapAxis, unit: RoadmapUnit): UnitMath {
  switch (unit) {
    case "number":
      return { step: 1, origin: axis.range.start, floor: (v) => Math.floor(v), value: (s) => s };
    case "year":
      return { step: 1, origin: 0, floor: (v) => dateParts(v).year, value: (s) => rawDay(s, 0, 1) };
    case "quarter":
    case "month": {
      const step = unit === "quarter" ? 3 : 1;
      return {
        step,
        origin: 0,
        floor: (v) => {
          const p = dateParts(v);
          const serial = p.year * 12 + p.month;
          return serial - mod(serial, step);
        },
        value: (s) => rawDay(floorDiv(s, 12), mod(s, 12), 1),
      };
    }
  }
}

function serialSpan(math: UnitMath, range: RoadmapRange): { first: number; last: number } {
  const first = math.floor(range.start);
  let last = math.floor(range.end);
  if (math.value(last) < range.end) last += math.step;
  return { first, last };
}

/** How many units of `unit` the range touches, counted without listing them. */
export function roadmapUnitCount(axis: RoadmapAxis, range: RoadmapRange, unit: RoadmapUnit): number {
  const math = unitMath(axis, unit);
  const { first, last } = serialSpan(math, range);
  return Math.max(1, (last - first) / math.step);
}

/**
 * The ticks to draw across `visible` for a track `width` layout px wide: every n-th unit, with n chosen so that a tick
 * gets about `TICK_PX`. Numbers count from the start of the axis, months and quarters by calendar month, years by year,
 * so the same n always picks the same ticks. The first tick starts at or before `visible.start`. An infinite width lists
 * every unit (check `roadmapUnitCount` first).
 */
export function roadmapTicks(axis: RoadmapAxis, visible: RoadmapRange, unit: RoadmapUnit, width: number): RoadmapRange[] {
  const math = unitMath(axis, unit);
  const count = roadmapUnitCount(axis, visible, unit);
  const fit = Number.isFinite(width) ? Math.max(1, Math.floor(width / TICK_PX)) : Infinity;
  const interval = Math.max(1, Math.ceil(count / fit), Math.ceil(count / MAX_TICKS));
  const size = math.step * interval;
  const first = math.floor(visible.start);
  let serial = math.origin + floorDiv(first - math.origin, size) * size;
  const out: RoadmapRange[] = [];
  while (math.value(serial) < visible.end && out.length <= MAX_TICKS + 2) {
    out.push({ start: math.value(serial), end: math.value(serial + size) });
    serial += size;
  }
  return out;
}

/** Whether the axis-wide count of `unit` is small enough to keep a node for each unit. */
export function roadmapRetains(axis: RoadmapAxis, unit: RoadmapUnit): boolean {
  return roadmapUnitCount(axis, axis.range, unit) <= RETAIN_LIMIT;
}

/** The month serial (`year * 12 + month`) range touched by a date range, widened to whole months. */
function monthsOf(range: RoadmapRange): number {
  const math = unitMath({ kind: "date", range }, "month");
  const { first, last } = serialSpan(math, range);
  return last - first;
}

const isMonthStart = (day: number) => dateParts(day).date === 1;

/**
 * Whether `visible` is at most half of the axis, which opens the detail plans and the lower ticks. A date axis counts days,
 * or, when the axis starts and ends on month starts, months after widening `visible` to whole months; either is enough.
 */
export function roadmapHalfOrLess(axis: RoadmapAxis, visible: RoadmapRange): boolean {
  const total = axis.range.end - axis.range.start;
  if (2 * (visible.end - visible.start) <= total) return true;
  if (axis.kind === "number") return false;
  if (!isMonthStart(axis.range.start) || !isMonthStart(axis.range.end)) return false;
  return 2 * monthsOf(visible) <= monthsOf(axis.range);
}

/** Whether a window can take part in a sliding move: not too narrow for the coordinates, and every unit it draws retained. */
export function roadmapSlides(axis: RoadmapAxis, visible: RoadmapRange, units: readonly RoadmapUnit[]): boolean {
  const total = axis.range.end - axis.range.start;
  if (total > SLIDE_RATIO * (visible.end - visible.start)) return false;
  return units.every((u) => roadmapRetains(axis, u));
}

/** The UTC year and month (0-11) of a day number, for labels. */
export function roadmapDateParts(day: number): { year: number; month: number; date: number } {
  return dateParts(day);
}

/** The text of a unit as written in a stop's `window` (inclusive end), for the accessible names of bands. */
export function roadmapUnitText(kind: RoadmapAxis["kind"], range: RoadmapRange): { from: string; to: string } {
  if (kind === "number") return { from: String(range.start), to: String(range.end - 1) };
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const day = (d: number) => {
    const p = dateParts(d);
    return `${pad(p.year, 4)}-${pad(p.month + 1)}-${pad(p.date)}`;
  };
  return { from: day(range.start), to: day(range.end - 1) };
}
