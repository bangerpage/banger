import { SIZES } from "./attrs.js";
import { FRAME_HEIGHT } from "./camera.js";
import { frameName } from "./deck-check.js";
import { selectorOf } from "./element.js";
import { parseAt, parseSpan } from "./state.js";

/** The smallest size, in px on a 1920x1080 screen, that text reads at. A rule of thumb: no standard sets a minimum. */
export const MIN_SEEN_PX = 24;
/** Below `MIN_SEEN_PX` by more than this counts as too small, like `OVERFLOW_TOLERANCE_PX`. */
const SEEN_TOLERANCE_PX = 0.5;
/** Text under this accumulated opacity is not counted as seen. */
export const MIN_SEEN_OPACITY = 0.5;
/** More child frames than this under one parent stop reading well. */
export const MAX_CHILD_FRAMES = 6;

export interface FixEdit {
  /** CSS selector of an element in the deck's light DOM. */
  target: string;
  attr: "size" | "label-size";
  /** The effective value before the edit (the component's default when the attribute is missing). */
  from: string;
  to: string;
}

export interface Fix {
  kind: "raise-size" | "reduce-span" | "use-region-stops" | "split-children";
  description: string;
  applicability: "machine" | "manual";
  /** Only with `applicability: "machine"`: set `attr` of `target` to `to`. */
  edits?: FixEdit[];
  /** What the text would measure after the fix, by today's rendering rules (`predictSeenPx`). */
  predicted?: { seenPx: number };
  sideEffects: string[];
}

export interface Diagnostic {
  code: "seen-size" | "too-many-children" | "empty-cells";
  /** Only `warning` also goes into `ReadyReport.warnings`. */
  severity: "warning" | "info";
  message: string;
  frame: string;
  target?: { selector: string; count?: number };
  /** `seen-size` only. */
  measured?: { fontPx: number; scale: number; seenPx: number; minPx: number };
  /** Smallest edit first. */
  fixes: Fix[];
}

/** The component that owns a text's size attribute, with every size token's px in the current theme. */
export interface SizeOwner {
  selector: string;
  attr: "size" | "label-size";
  from: string;
  sizes: { token: string; px: number }[];
}

export interface SeenItem {
  selector: string;
  heading: boolean;
  fontPx: number;
  scale: number;
  seenPx: number;
  owner: SizeOwner | null;
}

type Pair = [number, number];

export interface FrameFacts {
  name: string;
  kind: "frame" | "region" | "focus";
  span: Pair;
  children: { at: Pair; span: Pair }[];
  /** The camera zoom at which a frame of this span fills the screen. */
  spanZoom: (span: Pair) => number;
}

export interface StructureFacts {
  name: string;
  selector: string;
  span: Pair;
  children: { at: Pair; span: Pair }[];
}

export interface SeenContext {
  kind: "frame" | "region" | "focus";
  /** The `bang-root`: its own opacity is not counted. */
  root: Element;
  frame: HTMLElement;
  /** The part of the page the camera shows, in client coordinates. */
  visible: { left: number; top: number; right: number; bottom: number };
  stageHeight: number;
  spanZoom: (span: Pair) => number;
}

/**
 * The size a text would read at after a change, by today's rendering rules: a frame's content shrinks in step with
 * the camera zoom. If the runtime starts scaling a parent's own content at its stop, replace the `zoom` branch.
 */
export function predictSeenPx(
  seenPx: number,
  change: { fontPx: [from: number, to: number] } | { zoom: [from: number, to: number] },
): number {
  const [from, to] = "fontPx" in change ? change.fontPx : change.zoom;
  return (seenPx * to) / from;
}

const round = (n: number, digits: number) => {
  const k = 10 ** digits;
  return Math.round(n * k) / k;
};

const REDUCE_SPAN_SIDE_EFFECT = "the parent's cells shrink to the cells its child frames use; the overview shows it smaller";

// The quote sits in the argument, not after "from ", so the built runtime has no `from "` that its bare-import check would read as an import.
const quoted = (pair: Pair) => `"${pair.join(",")}"`;

const reduceSpanDescription = (span: Pair, needed: Pair) =>
  `Reduce span from ${quoted(span)} to ${quoted(needed)}: the child frames end at column ${needed[0]} and row ${needed[1]}`;

const RAISE_SIDE_EFFECT = "the text takes more room; run banger check again, because the frame content may no longer fit its margins";

const REGION_FIX: Fix = {
  kind: "use-region-stops",
  applicability: "manual",
  description:
    'Show this frame in region stops (<bang-stop frame="..." region="x,y,w,h">) so each part fills the screen, and keep the whole frame for the last overview',
  sideEffects: ["the talk gets more stops"],
};

const SPLIT_FIX: Fix = {
  kind: "split-children",
  applicability: "manual",
  description: "Group the child frames under grandchild frames, or split the parent in two, so that it needs a smaller span",
  sideEffects: ["the deck's structure changes; its stops and notes have to follow"],
};

/** The smallest span that still holds every child frame, or null when it is no smaller than `span`. */
function neededSpan(span: Pair, children: StructureFacts["children"]): Pair | null {
  if (children.length === 0) return null;
  const cols = Math.max(...children.map((c) => c.at[0] + c.span[0]));
  const rows = Math.max(...children.map((c) => c.at[1] + c.span[1]));
  const needed: Pair = [Math.max(1, Math.min(span[0], cols)), Math.max(1, Math.min(span[1], rows))];
  return needed[0] < span[0] || needed[1] < span[1] ? needed : null;
}

function raiseSize(below: SeenItem[]): Fix | null {
  const owners = new Map<string, { owner: SizeOwner; item: SeenItem }>();
  for (const item of below) {
    if (!item.owner) return null;
    const key = `${item.owner.selector}\0${item.owner.attr}`;
    const known = owners.get(key);
    if (!known || item.scale < known.item.scale) owners.set(key, { owner: item.owner, item });
  }
  const edits: FixEdit[] = [];
  const predicted: number[] = [];
  for (const { owner, item } of owners.values()) {
    const next = [...owner.sizes]
      .sort((a, b) => a.px - b.px)
      .find((s) => s.px > item.fontPx && s.px * item.scale >= MIN_SEEN_PX);
    if (!next) return null;
    edits.push({ target: owner.selector, attr: owner.attr, from: owner.from, to: next.token });
    predicted.push(predictSeenPx(item.seenPx, { fontPx: [item.fontPx, next.px] }));
  }
  if (edits.length === 0) return null;
  const list = edits.map((e) => `${e.target} ${e.attr} ${e.from} -> ${e.to}`).join(", ");
  return {
    kind: "raise-size",
    description: `Raise ${edits.length} size${edits.length === 1 ? "" : "s"}: ${list}`,
    applicability: "machine",
    edits,
    predicted: { seenPx: round(Math.min(...predicted), 3) },
    sideEffects: [RAISE_SIDE_EFFECT],
  };
}

/** One diagnostic per role (headings, other text): the smallest block represents the group. Pure: no DOM. */
export function buildSeenDiagnostics(items: readonly SeenItem[], facts: FrameFacts): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const heading of [true, false]) {
    const below = items.filter((i) => i.heading === heading && i.seenPx < MIN_SEEN_PX - SEEN_TOLERANCE_PX);
    if (below.length === 0) continue;
    const rep = below.reduce((min, i) => (i.seenPx < min.seenPx ? i : min));
    const more = below.length > 1 ? ` (and ${below.length - 1} more like it)` : "";
    const role = heading ? "heading" : "text";
    const fixes: Fix[] = [];
    const raise = raiseSize(below);
    if (raise) fixes.push(raise);
    if (facts.kind === "frame") {
      const needed = facts.children.length >= 1 ? neededSpan(facts.span, facts.children) : null;
      if (needed) {
        const seenPx = predictSeenPx(rep.seenPx, { zoom: [facts.spanZoom(facts.span), facts.spanZoom(needed)] });
        if (seenPx >= MIN_SEEN_PX) {
          fixes.push({
            kind: "reduce-span",
            applicability: "manual",
            description: reduceSpanDescription(facts.span, needed),
            predicted: { seenPx: round(seenPx, 3) },
            sideEffects: [REDUCE_SPAN_SIDE_EFFECT],
          });
        }
      }
      if (facts.span[0] > 1 || facts.span[1] > 1) fixes.push(REGION_FIX);
      if (facts.children.length >= 2) fixes.push(SPLIT_FIX);
    }
    out.push({
      code: "seen-size",
      severity: heading ? "warning" : "info",
      message: `${rep.selector}: the ${role} reads at about ${round(rep.seenPx, 1)}px on a 1920x1080 screen at this stop, under the ${MIN_SEEN_PX}px that can be read${more}; raise its size or show the frame larger`,
      frame: facts.name,
      target: { selector: rep.selector, count: below.length },
      measured: { fontPx: round(rep.fontPx, 3), scale: round(rep.scale, 3), seenPx: round(rep.seenPx, 3), minPx: MIN_SEEN_PX },
      fixes,
    });
  }
  return out;
}

/** Too many child frames, and cells of the parent that no child covers. Pure: no DOM. */
export function buildStructureDiagnostics(facts: StructureFacts): Diagnostic[] {
  const { children, span } = facts;
  if (children.length === 0) return [];
  const out: Diagnostic[] = [];
  if (children.length > MAX_CHILD_FRAMES) {
    out.push({
      code: "too-many-children",
      severity: "info",
      message: `${facts.name}: it holds ${children.length} child frames; ${MAX_CHILD_FRAMES} or fewer read well, so group them under grandchild frames or split the parent`,
      frame: facts.name,
      target: { selector: facts.selector, count: children.length },
      fixes: [SPLIT_FIX],
    });
  }
  const [cols, rows] = span;
  const used = new Set<string>();
  for (const child of children) {
    for (let x = child.at[0]; x < Math.min(cols, child.at[0] + child.span[0]); x++) {
      for (let y = child.at[1]; y < Math.min(rows, child.at[1] + child.span[1]); y++) used.add(`${x},${y}`);
    }
  }
  let empty = 0;
  for (let x = 0; x < cols; x++) for (let y = 1; y < rows; y++) if (!used.has(`${x},${y}`)) empty += 1;
  if (empty > 0) {
    const needed = neededSpan(span, children);
    out.push({
      code: "empty-cells",
      severity: "info",
      message: `${facts.name}: ${empty} of the cells of its span="${cols},${rows}" below the top row hold no child frame; give it a span that fits its children`,
      frame: facts.name,
      target: { selector: facts.selector, count: empty },
      fixes: needed
        ? [
            {
              kind: "reduce-span",
              applicability: "manual",
              description: reduceSpanDescription(span, needed),
              sideEffects: [REDUCE_SPAN_SIDE_EFFECT],
            },
          ]
        : [],
    });
  }
  return out;
}

const SKIPPED_TAGS = new Set(["script", "style", "bang-notes", "bang-frame"]);
const DEFAULT_SIZE: Record<string, string> = { "bang-title": "l", "bang-text": "s", "bang-list": "s" };

function flatParent(el: Element): Element | null {
  if (el.assignedSlot) return el.assignedSlot;
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

/** The element in the deck's light DOM that names `el`: a shadow root's inside cannot be addressed by a selector. */
function lightSelector(el: Element): string {
  let node = el;
  for (let root = node.getRootNode(); root instanceof ShadowRoot; root = node.getRootNode()) node = root.host;
  return selectorOf(node);
}

function shadowPart(el: Element, tag: string, cls: string): Element | null {
  const root = el.getRootNode();
  return root instanceof ShadowRoot && root.host.localName === tag && el.classList.contains(cls) ? root.host : null;
}

function sizeOwner(from: Element, frame: Element, fontPx: number): { heading: boolean; owner: SizeOwner | null } {
  let heading = false;
  let found: { el: Element; attr: "size" | "label-size"; fallback: string } | null = null;
  for (let el: Element | null = from; el && el !== frame; el = flatParent(el)) {
    if (el.localName === "bang-title") heading = true;
    const value = shadowPart(el, "bang-stat", "value");
    if (value) heading = true;
    if (found) continue;
    if (value) found = { el: value, attr: "size", fallback: "xl" };
    else if (shadowPart(el, "bang-stat", "label")) found = { el: shadowPart(el, "bang-stat", "label") as Element, attr: "label-size", fallback: "xs" };
    else if (el.localName in DEFAULT_SIZE) found = { el, attr: "size", fallback: DEFAULT_SIZE[el.localName] };
  }
  if (!found) return { heading, owner: null };
  const raw = found.el.getAttribute(found.attr);
  const current = raw !== null && (SIZES as readonly string[]).includes(raw) ? raw : found.fallback;
  const style = getComputedStyle(found.el);
  const sizes = SIZES.map((token) => ({ token, px: parseFloat(style.getPropertyValue(`--bang-size-${token}`)) }));
  const currentPx = sizes.find((s) => s.token === current)?.px ?? NaN;
  if (sizes.some((s) => !Number.isFinite(s.px)) || Math.abs(fontPx - currentPx) > 0.5) return { heading, owner: null };
  return { heading, owner: { selector: lightSelector(found.el), attr: found.attr, from: current, sizes } };
}

/** Walks the frame's own text (not its child frames') and keeps, per block, the item that reads smallest. */
export function measureSeenItems(ctx: SeenContext): SeenItem[] {
  const opacityMemo = new Map<Element, number>();
  const cumulativeOpacity = (el: Element | null): number => {
    if (!el || el === ctx.root) return 1;
    let value = opacityMemo.get(el);
    if (value === undefined) {
      value = Number(getComputedStyle(el).opacity) * cumulativeOpacity(flatParent(el));
      opacityMemo.set(el, value);
    }
    return value;
  };
  const blockOf = (el: Element): HTMLElement | null => {
    for (let node: Element | null = el; node; node = flatParent(node)) {
      if (node instanceof HTMLElement) {
        const display = getComputedStyle(node).display;
        if (display !== "inline" && display !== "contents" && node.offsetWidth > 0) return node;
      }
      if (node === ctx.frame) break;
    }
    return null;
  };
  const perBlock = new Map<HTMLElement, SeenItem>();
  const range = document.createRange();
  const visit = (node: Node) => {
    if (node instanceof Element) {
      if (SKIPPED_TAGS.has(node.localName)) return;
      if (node.shadowRoot) node.shadowRoot.childNodes.forEach(visit);
      node.childNodes.forEach(visit);
      return;
    }
    if (node.nodeType !== Node.TEXT_NODE || (node as Text).data.trim() === "") return;
    const parent = node.parentElement;
    if (!parent || parent instanceof SVGElement) return;
    const fontPx = parseFloat(getComputedStyle(parent).fontSize);
    if (!(fontPx > 0)) return;
    range.selectNodeContents(node);
    const ink = range.getBoundingClientRect();
    if (ink.width === 0 || ink.height === 0) return;
    const v = ctx.visible;
    if (Math.min(ink.right, v.right) - Math.max(ink.left, v.left) <= 0 || Math.min(ink.bottom, v.bottom) - Math.max(ink.top, v.top) <= 0) return;
    // A roadmap's axis and lanes clip what slides past their edges (data-bang-clip); text outside the clip is not seen.
    const clip = parent.closest("[data-bang-clip]")?.getBoundingClientRect();
    if (clip && (Math.min(ink.right, clip.right) - Math.max(ink.left, clip.left) <= 0 || Math.min(ink.bottom, clip.bottom) - Math.max(ink.top, clip.top) <= 0)) return;
    if (cumulativeOpacity(parent) < MIN_SEEN_OPACITY) return;
    const block = blockOf(parent);
    if (!block) return;
    const scale = (block.getBoundingClientRect().width / block.offsetWidth) * (FRAME_HEIGHT / ctx.stageHeight);
    const seenPx = fontPx * scale;
    if (!Number.isFinite(seenPx)) return;
    const known = perBlock.get(block);
    if (known && known.seenPx <= seenPx) return;
    const { heading, owner } = sizeOwner(parent, ctx.frame, fontPx);
    perBlock.set(block, { selector: lightSelector(block), heading, fontPx, scale, seenPx, owner });
  };
  ctx.frame.childNodes.forEach(visit);
  return [...perBlock.values()];
}

const childFacts = (frame: HTMLElement) =>
  [...frame.children]
    .filter((c) => c.localName === "bang-frame")
    .map((c) => ({ at: parseAt(c.getAttribute("at")), span: parseSpan(c.getAttribute("span")) }));

/** Diagnostics for how small the stop's own text reads. */
export function seenSizeDiagnostics(ctx: SeenContext): Diagnostic[] {
  const facts: FrameFacts = {
    name: frameName(ctx.frame),
    kind: ctx.kind,
    span: parseSpan(ctx.frame.getAttribute("span")),
    children: childFacts(ctx.frame),
    spanZoom: ctx.spanZoom,
  };
  return buildSeenDiagnostics(measureSeenItems(ctx), facts);
}

/** Diagnostics for how a frame holds its child frames. */
export function structureDiagnostics(frame: HTMLElement): Diagnostic[] {
  return buildStructureDiagnostics({
    name: frameName(frame),
    selector: selectorOf(frame),
    span: parseSpan(frame.getAttribute("span")),
    children: childFacts(frame),
  });
}
