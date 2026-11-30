import { css, html, nothing, svg, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import { pick, TONES } from "../attrs.js";
import { BangElement, defineOnce } from "../element.js";
import { PEN_KINDS, penPaths } from "../pen-geometry.js";
import { findPenTarget, frameBox, targetBoxes, type PenTarget } from "../pen-target.js";

interface Marks {
  w: number;
  h: number;
  paths: string[];
}

const EMPTY: Marks = { w: 0, h: 0, paths: [] };

const sameMarks = (a: Marks, b: Marks): boolean =>
  a.w === b.w && a.h === b.h && a.paths.length === b.paths.length && a.paths.every((d, i) => d === b.paths[i]);

/**
 * A hand-drawn circle, underline or arrow laid over an element of the same frame, placed by its `id`.
 *
 * Required: `target`, the `id` of the element to point at; write no coordinates. Put it directly under the `bang-frame` (before or after the title and body; it takes no room in the layout). `kind` is `circle` (default), `underline` or `arrow`; an arrow leaves from the side of the target that has the most room to the frame edge. To point at one word, wrap it in `<mark id="x">` (or `<b>`, `<i>`, `<span>`) and use that `id`. Text targets are measured by their lines, so a short sentence is circled tightly. `data-step="n"` makes the mark appear at step n, drawn as a stroke; it must not appear before its target does. A target inside a child frame is pointed at by a `bang-pen` inside that child frame. The same `target` and `kind` always draw the same shape.
 *
 * ```html
 * <bang-pen target="word" kind="circle" data-step="1"></bang-pen>
 * ```
 *
 * @element bang-pen
 */
export class BangPen extends BangElement {
  static styles = css`
    :host {
      display: block;
      position: absolute;
      inset: 0;
      z-index: 1;
      pointer-events: none;
    }
    svg {
      display: block;
      width: 100%;
      height: 100%;
    }
    path {
      fill: none;
      stroke: currentColor;
      stroke-width: 6;
      stroke-linecap: round;
      stroke-linejoin: round;
      stroke-dasharray: 1;
      stroke-dashoffset: 0;
      transition: stroke-dashoffset var(--bang-duration-fast, 200ms) ease-out;
    }
    :host([data-bang-hidden]) path {
      stroke-dashoffset: 1;
    }
  `;

  /** Required. The `id` of the element in the same frame to point at. */
  @property() target = "";

  // The union is spelled as literals because scripts/gen-skill.mjs reads this form; do not fold it into (typeof PEN_KINDS)[number].
  /** The shape: a ring around the target, a line under its text, or an arrow pointing at it. */
  @property() kind: "circle" | "underline" | "arrow" = "circle";

  /** Colour. */
  @property() tone: "default" | "muted" | "accent" = "accent";

  @state() private marks: Marks = EMPTY;

  private observed = new Set<Element>();
  private resizer: ResizeObserver | null = null;
  private langWatcher: MutationObserver | null = null;
  private listenFrame: Element | null = null;

  private readonly onSettled = () => this.measure();

  connectedCallback(): void {
    super.connectedCallback();
    if (typeof ResizeObserver === "function") this.resizer = new ResizeObserver(() => this.measure());
    document.fonts?.addEventListener?.("loadingdone", this.onSettled);
    const parent = this.parentElement;
    if (parent?.localName === "bang-frame") {
      this.listenFrame = parent;
      parent.addEventListener("load", this.onSettled, true);
      parent.addEventListener("error", this.onSettled, true);
    }
    const root = this.closest("bang-root");
    if (root && typeof MutationObserver === "function") {
      this.langWatcher = new MutationObserver(() => this.measure());
      this.langWatcher.observe(root, { attributes: true, attributeFilter: ["lang"] });
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.fonts?.removeEventListener?.("loadingdone", this.onSettled);
    this.listenFrame?.removeEventListener("load", this.onSettled, true);
    this.listenFrame?.removeEventListener("error", this.onSettled, true);
    this.listenFrame = null;
    this.langWatcher?.disconnect();
    this.langWatcher = null;
    this.resizer?.disconnect();
    this.resizer = null;
    this.observed.clear();
  }

  protected willUpdate(changed: PropertyValues): void {
    if (changed.has("target") || changed.has("kind")) this.measure();
  }

  /** Observes the frame, the target and the frame's other direct children; only the difference from last time is (un)observed, because every `observe()` fires a notification that calls `measure()` again. */
  private observe(found: PenTarget): void {
    if (!this.resizer) return;
    const want = new Set<Element>();
    const frame = this.parentElement?.localName === "bang-frame" ? this.parentElement : null;
    if (frame) {
      want.add(frame);
      for (const child of frame.children) if (child.localName !== "bang-pen") want.add(child);
    }
    if (found.kind === "ok") want.add(found.el);
    for (const el of this.observed) {
      if (!want.has(el)) {
        this.resizer.unobserve(el);
        this.observed.delete(el);
      }
    }
    for (const el of want) {
      if (this.observed.has(el)) continue;
      this.resizer.observe(el);
      this.observed.add(el);
    }
  }

  /** Reads the target's position and redraws the mark in the frame's layout px. Called by the runtime after every step change and by `ready()`. */
  measure(): void {
    if (!this.isConnected) return;
    const found = findPenTarget(this);
    this.observe(found);
    let next = EMPTY;
    if (found.kind === "ok") {
      const width = found.frame.offsetWidth;
      const height = found.frame.offsetHeight;
      if (width > 0 && height > 0) {
        const outer = found.frame.getBoundingClientRect();
        const lines = targetBoxes(found.el)
          .map((r) => frameBox(outer, r, width))
          .map((b) => ({ x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) }))
          .filter((b) => b.w > 0 && b.h > 0);
        if (lines.length > 0) {
          const x0 = Math.min(...lines.map((b) => b.x));
          const y0 = Math.min(...lines.map((b) => b.y));
          const x1 = Math.max(...lines.map((b) => b.x + b.w));
          const y1 = Math.max(...lines.map((b) => b.y + b.h));
          const kind = pick(this, "kind", PEN_KINDS, "circle");
          const target = this.getAttribute("target")?.trim() ?? "";
          next = {
            w: width,
            h: height,
            paths: penPaths({
              kind,
              target,
              box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
              lines: kind === "underline" ? lines : [],
              frame: { w: width, h: height },
            }),
          };
        }
      }
    }
    if (sameMarks(next, this.marks)) return;
    this.marks = next;
  }

  render() {
    const tone = pick(this, "tone", TONES, "accent");
    pick(this, "kind", PEN_KINDS, "circle");
    const { w, h, paths } = this.marks;
    return html`<style>
        :host { color: var(--bang-tone-${tone}); }
      </style>${paths.length === 0
        ? nothing
        : html`<svg viewBox="0 0 ${w} ${h}" aria-hidden="true">${paths.map((d) => svg`<path d=${d} pathLength="1"></path>`)}</svg>`}`;
  }
}

defineOnce("bang-pen", BangPen);
