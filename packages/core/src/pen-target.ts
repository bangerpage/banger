import { inLanguage } from "./language.js";
import { isRoadmapPart } from "./content/roadmap-parts.js";

export interface BoxLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type PenTarget =
  | { kind: "ok"; frame: HTMLElement; el: HTMLElement }
  | { kind: "misplaced" }
  | { kind: "no-id" }
  | { kind: "missing"; frame: HTMLElement }
  | { kind: "in-child"; frame: HTMLElement; child: HTMLElement }
  /** A lane, plan or period of a roadmap: not drawn by itself, so nothing can be pointed at. */
  | { kind: "roadmap-part"; frame: HTMLElement };

export type Found = { kind: "ok"; el: HTMLElement } | { kind: "in-child"; child: HTMLElement } | { kind: "missing" };

/**
 * The element with `id` inside `frame`, ignoring the ones another language hides. By default only the frame's own
 * content counts (an element inside a child frame gives `in-child`); with `intoChildren` the first match anywhere counts.
 */
export function findInFrame(frame: Element, id: string, opts: { skip?: Element; intoChildren?: boolean } = {}): Found {
  const found = [...frame.querySelectorAll<HTMLElement>(`#${CSS.escape(id)}`)].filter((e) => e !== opts.skip && inLanguage(e));
  if (opts.intoChildren) return found[0] ? { kind: "ok", el: found[0] } : { kind: "missing" };
  const own = found.find((e) => e.closest("bang-frame") === frame);
  if (own) return { kind: "ok", el: own };
  const inner = found[0]?.closest("bang-frame");
  return inner ? { kind: "in-child", child: inner as HTMLElement } : { kind: "missing" };
}

export function findPenTarget(pen: Element): PenTarget {
  const frame = pen.parentElement;
  if (!frame || frame.localName !== "bang-frame") return { kind: "misplaced" };
  const id = pen.getAttribute("target")?.trim() ?? "";
  if (id === "") return { kind: "no-id" };
  const r = findInFrame(frame, id, { skip: pen });
  if (r.kind === "ok") return isRoadmapPart(r.el) ? { kind: "roadmap-part", frame } : { kind: "ok", frame, el: r.el };
  return r.kind === "in-child" ? { kind: "in-child", frame, child: r.child } : { kind: "missing", frame };
}

/** Converts a screen rect into layout px with the frame's top-left as the origin; the screen-to-layout ratio cancels the camera's zoom. Not rounded. */
export function frameBox(outer: BoxLike, inner: BoxLike, layoutWidth: number): { x: number; y: number; w: number; h: number } {
  const scale = outer.width / layoutWidth;
  return {
    x: (inner.left - outer.left) / scale,
    y: (inner.top - outer.top) / scale,
    w: inner.width / scale,
    h: inner.height / scale,
  };
}

const TEXT_TAGS = new Set(["bang-text", "bang-title", "li", "b", "mark", "i", "span"]);

/** The rectangle of each line of text in `el`, top to bottom, in screen px. Without text: the element's own box. */
export function textLines(el: Element): BoxLike[] {
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).sort((a, b) => a.top - b.top || a.left - b.left);
  range.detach();
  if (rects.length === 0) return [el.getBoundingClientRect()];
  const lines: { left: number; top: number; right: number; bottom: number }[] = [];
  for (const r of rects) {
    const last = lines[lines.length - 1];
    if (last) {
      const overlap = Math.min(last.bottom, r.bottom) - Math.max(last.top, r.top);
      if (overlap >= Math.min(last.bottom - last.top, r.height) / 2) {
        last.left = Math.min(last.left, r.left);
        last.top = Math.min(last.top, r.top);
        last.right = Math.max(last.right, r.right);
        last.bottom = Math.max(last.bottom, r.bottom);
        continue;
      }
    }
    lines.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  }
  return lines.map((l) => ({ left: l.left, top: l.top, width: l.right - l.left, height: l.bottom - l.top }));
}

/** What a mark is measured against: the lines of text for a text element (a block's own box spans the whole row), the box otherwise. */
export function targetBoxes(el: Element): BoxLike[] {
  return TEXT_TAGS.has(el.localName) ? textLines(el) : [el.getBoundingClientRect()];
}

/** True when the mark's target contains the focused element or is inside it, so a focus stop keeps the mark at full strength. */
export function penOnPath(pen: Element, focus: Element): boolean {
  const t = findPenTarget(pen);
  return t.kind === "ok" && (t.el.contains(focus) || focus.contains(t.el));
}

/** The same for a balloon and its speaker. */
export function bubbleOnPath(bubble: Element, focus: Element): boolean {
  const frame = bubble.closest("bang-frame");
  const id = bubble.getAttribute("from")?.trim() ?? "";
  if (!frame || id === "") return false;
  const t = findInFrame(frame, id, { skip: bubble });
  return t.kind === "ok" && (t.el.contains(focus) || focus.contains(t.el));
}
