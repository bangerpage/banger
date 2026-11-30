export const PEN_KINDS = ["circle", "underline", "arrow"] as const;
export type PenKind = (typeof PEN_KINDS)[number];

/** A rectangle in the frame's layout px, origin at the frame's top-left. */
export interface PenBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PenInput {
  kind: PenKind;
  /** The `target` id; with `kind` it seeds the hand-drawn wobble, so the same deck always draws the same marks. */
  target: string;
  /** The target's rectangle (for text, the bounding box of its lines). */
  box: PenBox;
  /** One rectangle per text line, top to bottom; only `underline` reads it. */
  lines: PenBox[];
  frame: { w: number; h: number };
}

/** Distance between the arrow tip and the edge of the target. */
const GAP = 10;

type Point = [number, number];

/** FNV-1a, 32 bit. */
export function seedOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** mulberry32: a deterministic stream of numbers in [0, 1). */
export function makeRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fmt = (v: number): string => String(Number(v.toFixed(1)));
const pt = (p: Point): string => `${fmt(p[0])} ${fmt(p[1])}`;
const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/** A path through the midpoints of the points as quadratic curves, so a rough polyline reads as one stroke. */
function smooth(points: Point[]): string {
  let d = `M ${pt(points[0])}`;
  for (let i = 1; i < points.length - 1; i++) {
    const mid: Point = [(points[i][0] + points[i + 1][0]) / 2, (points[i][1] + points[i + 1][1]) / 2];
    d += ` Q ${pt(points[i])} ${pt(mid)}`;
  }
  return `${d} L ${pt(points[points.length - 1])}`;
}

function circle(box: PenBox, rand: () => number): string[] {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const rx = (box.w / 2) * 1.2 + 20;
  const ry = (box.h / 2) * 1.2 + 14;
  const phase = rand() * 2 * Math.PI;
  const start = -0.75 * Math.PI + (rand() - 0.5) * 0.4;
  const turns = 1.08;
  const n = 36;
  const points: Point[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const a = start + 2 * Math.PI * turns * t;
    const wob = 1 + 0.02 * Math.sin(3 * a + phase) + 0.02 * (t - 0.5);
    points.push([cx + rx * wob * Math.cos(a), cy + ry * wob * Math.sin(a)]);
  }
  return [smooth(points)];
}

function underline(lines: PenBox[], rand: () => number): string[] {
  return lines.map((line) => {
    const x0 = line.x - 6 + (rand() - 0.5) * 6;
    const x1 = line.x + line.w + 6 + (rand() - 0.5) * 6;
    const y = line.y + line.h + 4;
    const n = Math.max(3, Math.round((x1 - x0) / 120) + 1);
    const points: Point[] = [];
    for (let i = 0; i < n; i++) points.push([x0 + ((x1 - x0) * i) / (n - 1), y + (rand() - 0.5) * 5]);
    return smooth(points);
  });
}

const SIDES = ["right", "left", "bottom", "top"] as const;
const OUTWARD: Record<(typeof SIDES)[number], Point> = { right: [1, 0], left: [-1, 0], bottom: [0, 1], top: [0, -1] };

function arrow(box: PenBox, frame: { w: number; h: number }, rand: () => number): string[] {
  const room = {
    left: Math.max(box.x - GAP, 0),
    right: Math.max(frame.w - box.x - box.w - GAP, 0),
    top: Math.max(box.y - GAP, 0),
    bottom: Math.max(frame.h - box.y - box.h - GAP, 0),
  };
  let side: (typeof SIDES)[number] = SIDES[0];
  for (const s of SIDES) if (room[s] > room[side]) side = s;
  const length = Math.min(clamp(0.5 * Math.max(box.w, box.h), 72, 220), room[side]);
  if (length < 1) return [];
  const [dx, dy] = OUTWARD[side];
  const edge: Point = [box.x + box.w / 2 + (dx * box.w) / 2, box.y + box.h / 2 + (dy * box.h) / 2];
  const tip: Point = [edge[0] + dx * GAP, edge[1] + dy * GAP];
  const tail: Point = [tip[0] + dx * length, tip[1] + dy * length];
  const bend = (rand() < 0.5 ? -1 : 1) * (0.18 + 0.1 * rand()) * length;
  const ctrl: Point = [(tail[0] + tip[0]) / 2 + -dy * bend, (tail[1] + tip[1]) / 2 + dx * bend];
  const tx = tip[0] - ctrl[0];
  const ty = tip[1] - ctrl[1];
  const norm = Math.hypot(tx, ty) || 1;
  const t: Point = [tx / norm, ty / norm];
  const head = clamp(0.28 * length, 14, 30);
  const rotate = (v: Point, deg: number): Point => {
    const r = (deg * Math.PI) / 180;
    return [v[0] * Math.cos(r) - v[1] * Math.sin(r), v[0] * Math.sin(r) + v[1] * Math.cos(r)];
  };
  const r1 = rotate(t, 28);
  const r2 = rotate(t, -28);
  const h1: Point = [tip[0] - r1[0] * head, tip[1] - r1[1] * head];
  const h2: Point = [tip[0] - r2[0] * head, tip[1] - r2[1] * head];
  return [`M ${pt(tail)} Q ${pt(ctrl)} ${pt(tip)} M ${pt(h1)} L ${pt(tip)} L ${pt(h2)}`];
}

/** SVG path data (`d`) for one mark, in the frame's layout px. A pure function: the same input gives the same strings. */
export function penPaths(input: PenInput): string[] {
  const rand = makeRandom(seedOf(`${input.target}|${input.kind}`));
  if (input.kind === "circle") return circle(input.box, rand);
  if (input.kind === "underline") return underline(input.lines, rand);
  return arrow(input.box, input.frame, rand);
}
