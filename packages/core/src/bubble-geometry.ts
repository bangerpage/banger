export const BUBBLE_KINDS = ["speech", "thought"] as const;
export type BubbleKind = (typeof BUBBLE_KINDS)[number];
export const BUBBLE_SHAPES = ["ellipse", "round", "shout"] as const;
export type BubbleOutline = (typeof BUBBLE_SHAPES)[number];
export const BUBBLE_TAILS = ["long", "short"] as const;
export type BubbleTail = (typeof BUBBLE_TAILS)[number];

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

/** A point inside a box as fractions of its width and height. */
export type Spot = Point;

/** Half the angle the base of the tail takes on the balloon, in radians of the ellipse's own parameter. */
const TAIL_HALF_ANGLE = 0.2;
/** The tip stays at least this far outside the balloon, as a share of its radius in that direction. */
const TIP_CLEARANCE = 1.25;
/** How long a short tail is at most, as a share of the balloon's smaller side, and within these px. */
const SHORT_SHARE = 0.25;
const SHORT_MIN = 24;
const SHORT_MAX = 72;
/** Half the width of a short tail's base, as a share of its length. */
const SHORT_BASE = 0.45;
/** Half the base of a tail on a round or shout balloon, along its outline, as a share of the smaller side and at most this many px. */
const POLY_BASE_SHARE = 0.2;
const POLY_BASE_MAX = 80;
/** The corner radius of a round balloon, as a share of its smaller side and at most this many px. */
const ROUND_SHARE = 0.2;
const ROUND_MAX = 56;
/** How far in from the side a shout balloon's point starts, as a share of its height. */
const SHOUT_DEPTH = 0.3;
const DOT_RADII = [0.2, 0.145, 0.095];
const DOT_MAX = [42, 30, 20];

const round = (n: number) => Math.round(n * 10) / 10;

/** `"640,360"` -> a point in px; null when it is not two plain numbers. */
export function parsePoint(value: string | null): Point | null {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(value ?? "");
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}

/** `"80%,75%"` -> fractions; null unless both are percentages from 0 to 100. */
export function parseSpot(value: string | null): Spot | null {
  const m = /^\s*(\d+(?:\.\d+)?)%\s*,\s*(\d+(?:\.\d+)?)%\s*$/.exec(value ?? "");
  if (!m) return null;
  const spot = { x: Number(m[1]) / 100, y: Number(m[2]) / 100 };
  return spot.x <= 1 && spot.y <= 1 ? spot : null;
}

/** The room on each side of a `w` x `h` text block that keeps its corners inside the outline drawn around it. */
export function bubblePadding(w: number, h: number, shape: BubbleOutline = "ellipse"): { x: number; y: number } {
  if (shape === "round") return { x: Math.round(h * 0.12 + 28), y: Math.round(h * 0.08 + 18) };
  // The points take SHOUT_DEPTH of the height from each side, so the words keep that share of their own height clear of it.
  if (shape === "shout") return { x: Math.round(h * SHOUT_DEPTH + 28), y: Math.round(h * 0.1 + 18) };
  return { x: Math.round(w * 0.2 + 16), y: Math.round(h * 0.2 + 16) };
}

/**
 * How far `p` is from the centre of `balloon`, where 1 is on the outline. Along any line through the centre it grows
 * evenly with the distance, for every shape.
 */
export function reachOf(balloon: Box, p: Point, shape: BubbleOutline = "ellipse"): number {
  const c = { x: balloon.x + balloon.w / 2, y: balloon.y + balloon.h / 2 };
  if (shape === "ellipse") return Math.hypot((p.x - c.x) / (balloon.w / 2), (p.y - c.y) / (balloon.h / 2));
  if (p.x === c.x && p.y === c.y) return 0;
  const { s } = rayExit(outlinePoints(shape, balloon), c, { x: p.x - c.x, y: p.y - c.y });
  return s > 0 && Number.isFinite(s) ? 1 / s : Infinity;
}

/**
 * Where the tail ends. With `spot`, exactly that point of the speaker. Without it, a point on the line from the speaker's
 * centre to the balloon: a little inside the speaker's edge for speech, on the edge for thought, and nearer to the centre
 * when the balloon covers that edge. Null when the balloon covers the point, so there is nothing to draw.
 */
export function tipOf(kind: BubbleKind, balloon: Box, speaker: Box, spot: Spot | null, shape: BubbleOutline = "ellipse"): Point | null {
  if (spot) {
    const p = { x: speaker.x + speaker.w * spot.x, y: speaker.y + speaker.h * spot.y };
    return reachOf(balloon, p, shape) > 1 ? p : null;
  }
  const c = { x: speaker.x + speaker.w / 2, y: speaker.y + speaker.h / 2 };
  const reach = reachOf(balloon, c, shape);
  if (reach <= 1) return null;
  const dx = balloon.x + balloon.w / 2 - c.x;
  const dy = balloon.y + balloon.h / 2 - c.y;
  const edge = Math.min(dx === 0 ? Infinity : speaker.w / 2 / Math.abs(dx), dy === 0 ? Infinity : speaker.h / 2 / Math.abs(dy));
  const wanted = edge * (kind === "thought" ? 1 : 0.75);
  // Along this line the reach falls evenly from `reach` at the speaker's centre to 0 at the balloon's.
  const limit = Math.max(0, 1 - TIP_CLEARANCE / reach);
  const t = Math.min(wanted, limit);
  return { x: c.x + dx * t, y: c.y + dy * t };
}

export interface BubbleShape {
  /** The balloon's outline; for speech it includes the tail, so the two share one stroke. */
  outline: string;
  dots: { x: number; y: number; r: number }[];
}

export interface BubbleForm {
  shape?: BubbleOutline;
  tail?: BubbleTail;
}

/** The corners of a round or shout balloon, clockwise on screen; the round corners are short runs of points. */
export function outlinePoints(shape: Exclude<BubbleOutline, "ellipse">, box: Box): Point[] {
  const { x, y, w, h } = box;
  if (shape === "shout") {
    const k = Math.min(h * SHOUT_DEPTH, w / 2 - 1);
    return [
      { x: x + k, y },
      { x: x + w - k, y },
      { x: x + w, y: y + h / 2 },
      { x: x + w - k, y: y + h },
      { x: x + k, y: y + h },
      { x, y: y + h / 2 },
    ];
  }
  const r = Math.min(Math.min(w, h) * ROUND_SHARE, ROUND_MAX);
  const corners = [
    { cx: x + w - r, cy: y + r, from: -Math.PI / 2 },
    { cx: x + w - r, cy: y + h - r, from: 0 },
    { cx: x + r, cy: y + h - r, from: Math.PI / 2 },
    { cx: x + r, cy: y + r, from: Math.PI },
  ];
  const steps = 8;
  return corners.flatMap(({ cx, cy, from }) =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const a = from + ((Math.PI / 2) * i) / steps;
      return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
    }),
  );
}

/**
 * Where the ray from `c` towards `d` leaves the polygon `pts`: `s` with the exit at `c + s * d`, and `along`, the distance
 * along the outline from `pts[0]`.
 */
function rayExit(pts: Point[], c: Point, d: Point): { s: number; along: number } {
  let best = Infinity;
  let along = 0;
  let walked = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    const ex = q.x - p.x;
    const ey = q.y - p.y;
    const len = Math.hypot(ex, ey);
    const den = d.x * ey - d.y * ex;
    if (den !== 0) {
      const s = ((p.x - c.x) * ey - (p.y - c.y) * ex) / den;
      const u = ((p.x - c.x) * d.y - (p.y - c.y) * d.x) / den;
      if (s > 0 && u >= 0 && u <= 1 && s < best) {
        best = s;
        along = walked + u * len;
      }
    }
    walked += len;
  }
  return { s: best, along };
}

/** A polygon's outline as a walk: the point at a distance along it, and the corners strictly between two distances. */
function walker(pts: Point[]) {
  const starts: number[] = [];
  let total = 0;
  for (let i = 0; i < pts.length; i++) {
    starts.push(total);
    const q = pts[(i + 1) % pts.length];
    total += Math.hypot(q.x - pts[i].x, q.y - pts[i].y);
  }
  const wrap = (d: number) => ((d % total) + total) % total;
  const pointAt = (d: number): Point => {
    const t = wrap(d);
    let i = starts.length - 1;
    while (i > 0 && starts[i] > t) i--;
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    const u = len === 0 ? 0 : (t - starts[i]) / len;
    return { x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u };
  };
  const between = (from: number, to: number): Point[] => {
    const out: { d: number; p: Point }[] = [];
    const a = wrap(from);
    let b = wrap(to);
    if (b <= a) b += total;
    for (const lap of [0, total]) {
      starts.forEach((s, i) => {
        if (s + lap > a && s + lap < b) out.push({ d: s + lap, p: pts[i] });
      });
    }
    return out.sort((m, n) => m.d - n.d).map((o) => o.p);
  };
  return { total, pointAt, between };
}

/**
 * The outline of a balloon filling `balloon`, with its tail (or the three dots of a thought) reaching to `tip`.
 * A short tail points the same way but stops after a short stub.
 */
export function bubbleShape(kind: BubbleKind, balloon: Box, tip: Point | null, form: BubbleForm = {}): BubbleShape {
  const shape = form.shape ?? "ellipse";
  const a = balloon.w / 2;
  const b = balloon.h / 2;
  const cx = balloon.x + a;
  const cy = balloon.y + b;
  const at = (p: Point) => `${round(p.x)} ${round(p.y)}`;
  const arc = `A${round(a)} ${round(b)} 0`;
  const on = (angle: number): Point => ({ x: cx + a * Math.cos(angle), y: cy + b * Math.sin(angle) });
  const pts = shape === "ellipse" ? [] : outlinePoints(shape, balloon);
  const walk = pts.length > 0 ? walker(pts) : null;
  const whole = walk ? `M${pts.map(at).join("L")}Z` : `M${at(on(0))}${arc} 0 1 ${at(on(Math.PI))}${arc} 0 1 ${at(on(0))}Z`;
  if (!tip || a <= 0 || b <= 0) return { outline: whole, dots: [] };

  const angle = Math.atan2((tip.y - cy) / b, (tip.x - cx) / a);
  const along = walk ? rayExit(pts, { x: cx, y: cy }, { x: tip.x - cx, y: tip.y - cy }).along : 0;
  const edge = walk ? walk.pointAt(along) : on(angle);
  const full = Math.hypot(tip.x - edge.x, tip.y - edge.y);
  let end = tip;
  let length = full;
  if (form.tail === "short" && full > 0) {
    length = Math.min(full, Math.min(Math.max(Math.min(balloon.w, balloon.h) * SHORT_SHARE, SHORT_MIN), SHORT_MAX));
    end = { x: edge.x + ((tip.x - edge.x) * length) / full, y: edge.y + ((tip.y - edge.y) * length) / full };
  }
  const short = form.tail === "short";

  if (kind === "speech") {
    if (walk) {
      const half = Math.min(Math.min(balloon.w, balloon.h) * POLY_BASE_SHARE, POLY_BASE_MAX, short ? length * SHORT_BASE : Infinity);
      const corners = walk.between(along + half, along - half);
      return { outline: `M${at(end)}L${[walk.pointAt(along + half), ...corners, walk.pointAt(along - half)].map(at).join("L")}Z`, dots: [] };
    }
    // How fast the outline moves per radian here, to turn a short tail's base width in px into an angle.
    const speed = Math.hypot(a * Math.sin(angle), b * Math.cos(angle));
    const half = short && speed > 0 ? Math.min(TAIL_HALF_ANGLE, (length * SHORT_BASE) / speed) : TAIL_HALF_ANGLE;
    return {
      outline: `M${at(end)}L${at(on(angle + half))}${arc} 1 1 ${at(on(angle - half))}Z`,
      dots: [],
    };
  }
  if (length < 1) return { outline: whole, dots: [] };
  const radii = DOT_RADII.map((share, i) => Math.min(length * share, DOT_MAX[i]));
  const gap = (length - 2 * radii.reduce((sum, r) => sum + r, 0)) / radii.length;
  let walked = 0;
  const dots = radii.map((r) => {
    walked += gap + r;
    const p = { x: edge.x + ((end.x - edge.x) * walked) / length, y: edge.y + ((end.y - edge.y) * walked) / length };
    walked += r;
    return { x: round(p.x), y: round(p.y), r: round(r) };
  });
  return { outline: whole, dots };
}
