export const BUBBLE_KINDS = ["speech", "thought"] as const;
export type BubbleKind = (typeof BUBBLE_KINDS)[number];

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

/** The room on each side of a `w` x `h` text block that keeps its corners inside the ellipse drawn around it. */
export function bubblePadding(w: number, h: number): { x: number; y: number } {
  return { x: Math.round(w * 0.2 + 16), y: Math.round(h * 0.2 + 16) };
}

/** How far `p` is from the centre of `balloon`, where 1 is on the outline. */
export function reachOf(balloon: Box, p: Point): number {
  return Math.hypot((p.x - balloon.x - balloon.w / 2) / (balloon.w / 2), (p.y - balloon.y - balloon.h / 2) / (balloon.h / 2));
}

/**
 * Where the tail ends. With `spot`, exactly that point of the speaker. Without it, a point on the line from the speaker's
 * centre to the balloon: a little inside the speaker's edge for speech, on the edge for thought, and nearer to the centre
 * when the balloon covers that edge. Null when the balloon covers the point, so there is nothing to draw.
 */
export function tipOf(kind: BubbleKind, balloon: Box, speaker: Box, spot: Spot | null): Point | null {
  if (spot) {
    const p = { x: speaker.x + speaker.w * spot.x, y: speaker.y + speaker.h * spot.y };
    return reachOf(balloon, p) > 1 ? p : null;
  }
  const c = { x: speaker.x + speaker.w / 2, y: speaker.y + speaker.h / 2 };
  const reach = reachOf(balloon, c);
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

/** The outline of a balloon filling `balloon`, with its tail (or the three dots of a thought) reaching to `tip`. */
export function bubbleShape(kind: BubbleKind, balloon: Box, tip: Point | null): BubbleShape {
  const a = balloon.w / 2;
  const b = balloon.h / 2;
  const cx = balloon.x + a;
  const cy = balloon.y + b;
  const on = (angle: number): Point => ({ x: cx + a * Math.cos(angle), y: cy + b * Math.sin(angle) });
  const at = (p: Point) => `${round(p.x)} ${round(p.y)}`;
  const arc = `A${round(a)} ${round(b)} 0`;
  const whole = `M${at(on(0))}${arc} 0 1 ${at(on(Math.PI))}${arc} 0 1 ${at(on(0))}Z`;
  if (!tip || a <= 0 || b <= 0) return { outline: whole, dots: [] };
  const angle = Math.atan2((tip.y - cy) / b, (tip.x - cx) / a);
  if (kind === "speech") {
    return {
      outline: `M${at(tip)}L${at(on(angle + TAIL_HALF_ANGLE))}${arc} 1 1 ${at(on(angle - TAIL_HALF_ANGLE))}Z`,
      dots: [],
    };
  }
  const edge = on(angle);
  const length = Math.hypot(tip.x - edge.x, tip.y - edge.y);
  if (length < 1) return { outline: whole, dots: [] };
  const radii = DOT_RADII.map((share, i) => Math.min(length * share, DOT_MAX[i]));
  const gap = (length - 2 * radii.reduce((sum, r) => sum + r, 0)) / radii.length;
  let along = 0;
  const dots = radii.map((r) => {
    along += gap + r;
    const p = { x: edge.x + ((tip.x - edge.x) * along) / length, y: edge.y + ((tip.y - edge.y) * along) / length };
    along += r;
    return { x: round(p.x), y: round(p.y), r: round(r) };
  });
  return { outline: whole, dots };
}
