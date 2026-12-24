import { css, html, svg, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import { pick } from "../attrs.js";
import {
  BUBBLE_KINDS,
  BUBBLE_SHAPES,
  BUBBLE_TAILS,
  bubblePadding,
  bubbleShape,
  parsePoint,
  parseSpot,
  tipOf,
  type BubbleShape,
} from "../bubble-geometry.js";
import { BangElement, defineOnce } from "../element.js";
import { findInFrame, frameBox } from "../pen-target.js";
import { isRoadmapPart } from "./roadmap-parts.js";

const EMPTY: BubbleShape = { outline: "", dots: [] };

/**
 * A comic-style speech balloon whose tail reaches to the element that speaks.
 *
 * Write the words inside as `bang-text` or `bang-title`; the balloon grows to fit them. `from` is the `id` of the speaker in the same frame (a picture, a name): the tail follows it wherever it is, and without `from` there is no tail. `at="x,y"` puts the centre of the balloon there in px from the top left of the frame, over the other parts and without moving them; write such a balloon directly under the `bang-frame`, after what it may cover. Without `at` the balloon takes its place in the layout like a card. `shape` picks the outline and `tail="short"` stops the tail after a short stub that only points at the speaker, for a speaker far away. `data-step="n"` makes it appear at step n, and `data-effect="pop"` suits it.
 *
 * ```html
 * <bang-bubble from="alice" at="960,480"><bang-title>Hello!</bang-title></bang-bubble>
 * <bang-bubble from="bob" at="900,560" kind="thought"><bang-text size="xl">Who is that?</bang-text></bang-bubble>
 * <bang-bubble from="carol" at="960,300" shape="shout" tail="short"><bang-title>Wait!</bang-title></bang-bubble>
 * ```
 *
 * @element bang-bubble
 * @slot - The words, as `bang-text` or `bang-title`.
 */
export class BangBubble extends BangElement {
  static styles = css`
    :host {
      display: flex;
      align-items: center;
      justify-content: center;
      position: relative;
      isolation: isolate;
      flex: none;
      align-self: center;
      box-sizing: border-box;
      width: fit-content;
      max-width: 100%;
      text-align: center;
      color: var(--bang-color-ink);
    }
    :host([data-bang-placed]) {
      position: absolute;
      z-index: 1;
      width: max-content;
      max-width: 94%;
      transform: translate(-50%, -50%);
    }
    .words {
      min-width: 0;
    }
    svg {
      position: absolute;
      inset: 0;
      z-index: -1;
      width: 100%;
      height: 100%;
      overflow: visible;
      pointer-events: none;
      fill: var(--bang-color-surface);
      stroke: currentColor;
      stroke-width: 5;
      stroke-linejoin: miter;
      stroke-miterlimit: 10;
    }
  `;

  /** The `id` of the element in the same frame that speaks; the tail reaches to it. Without it the balloon has no tail. */
  @property() from = "";

  /** The exact point of the speaker the tail ends at, as "x%,y%" of its box (for example `80%,70%` for a mouth). Without it the tail ends just inside the near edge. */
  @property({ attribute: "from-at" }) fromAt = "";

  /** The centre of the balloon as "x,y" in px from the top left of the frame. Without it the balloon sits in the layout. */
  @property() at = "";

  /** The smallest size as "width,height" in px, to make a balloon larger than its words need. */
  @property() box = "";

  // The union is spelled as literals because scripts/gen-skill.mjs reads this form; do not fold it into (typeof BUBBLE_KINDS)[number].
  /** `speech` has a pointed tail; `thought` has three small circles. */
  @property() kind: "speech" | "thought" = "speech";

  /** `ellipse` is an oval, `round` a box with rounded corners, `shout` a box whose left and right sides come to a point. */
  @property() shape: "ellipse" | "round" | "shout" = "ellipse";

  /** `long` reaches all the way to the speaker; `short` is a short stub that points at the speaker. */
  @property() tail: "long" | "short" = "long";

  @state() private drawn: BubbleShape = EMPTY;

  /** True when the balloon hides the point its tail should reach. Read by `ready()`. */
  tailCovered = false;

  private resizer: ResizeObserver | null = null;
  private observed = new Set<Element>();
  private langWatcher: MutationObserver | null = null;
  private listenFrame: Element | null = null;

  private readonly onSettled = () => this.measure();

  connectedCallback(): void {
    super.connectedCallback();
    if (typeof ResizeObserver === "function") this.resizer = new ResizeObserver(this.onSettled);
    document.fonts?.addEventListener?.("loadingdone", this.onSettled);
    this.listenFrame = this.closest("bang-frame");
    this.listenFrame?.addEventListener("load", this.onSettled, true);
    const root = this.closest("bang-root");
    if (root && typeof MutationObserver === "function") {
      this.langWatcher = new MutationObserver(this.onSettled);
      this.langWatcher.observe(root, { attributes: true, attributeFilter: ["lang"] });
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.fonts?.removeEventListener?.("loadingdone", this.onSettled);
    this.listenFrame?.removeEventListener("load", this.onSettled, true);
    this.listenFrame = null;
    this.langWatcher?.disconnect();
    this.langWatcher = null;
    this.resizer?.disconnect();
    this.resizer = null;
    this.observed.clear();
  }

  protected firstUpdated(): void {
    this.measure();
  }

  protected updated(changed: PropertyValues): void {
    super.updated(changed);
    if (["from", "fromAt", "at", "box", "kind", "shape", "tail"].some((name) => changed.has(name))) this.measure();
  }

  private observe(want: Element[]): void {
    if (!this.resizer) return;
    for (const el of this.observed) {
      if (want.includes(el)) continue;
      this.resizer.unobserve(el);
      this.observed.delete(el);
    }
    for (const el of want) {
      if (this.observed.has(el)) continue;
      this.resizer.observe(el);
      this.observed.add(el);
    }
  }

  /** Sizes the balloon to its words and redraws the tail. Called by the runtime after every step change and by `ready()`. */
  measure(): void {
    const words = this.renderRoot?.querySelector<HTMLElement>(".words");
    const frame = this.closest<HTMLElement>("bang-frame");
    if (!this.isConnected || !words || !frame) return;

    const at = parsePoint(this.getAttribute("at"));
    this.toggleAttribute("data-bang-placed", at !== null);
    this.style.left = at ? `${at.x}px` : "";
    this.style.top = at ? `${at.y}px` : "";
    const box = parsePoint(this.getAttribute("box"));
    this.style.minWidth = box ? `${box.x}px` : "";
    this.style.minHeight = box ? `${box.y}px` : "";

    const shape = pick(this, "shape", BUBBLE_SHAPES, "ellipse");
    // Padding narrows words that wrap, which changes the padding again; each round leaves at most 0.4 of the last change.
    for (let i = 0; i < 8; i++) {
      const pad = bubblePadding(words.offsetWidth, words.offsetHeight, shape);
      const next = `${pad.y}px ${pad.x}px`;
      if (this.style.padding === next) break;
      this.style.padding = next;
    }

    const id = this.getAttribute("from")?.trim() ?? "";
    const found = id === "" ? null : findInFrame(frame, id, { skip: this });
    const speaker = found?.kind === "ok" && !isRoadmapPart(found.el) ? found.el : null;
    this.observe([frame, words, ...(speaker ? [speaker] : [])]);

    const w = this.offsetWidth;
    const h = this.offsetHeight;
    if (w === 0 || h === 0 || frame.offsetWidth === 0) return;
    const balloon = { x: 0, y: 0, w, h };
    const kind = pick(this, "kind", BUBBLE_KINDS, "speech");
    let tip = null;
    if (speaker) {
      const outer = frame.getBoundingClientRect();
      const own = frameBox(outer, this.getBoundingClientRect(), frame.offsetWidth);
      const target = frameBox(outer, speaker.getBoundingClientRect(), frame.offsetWidth);
      // A data-effect shifts (translate) or shrinks (scale) the balloon while it enters; the tail is drawn for where it settles.
      // scale applies on top of the transform that centres a placed balloon on at, so it also shrinks that shift by (1 - scale).
      const style = getComputedStyle(this);
      const shift = style.translate.split(" ").map((v) => parseFloat(v) || 0);
      const scale = style.scale === "none" ? [1] : style.scale.split(" ").map((v) => parseFloat(v) || 1);
      const centring = style.transform === "none" ? { e: 0, f: 0 } : new DOMMatrixReadOnly(style.transform);
      const sx = scale[0] ?? 1;
      const sy = scale[1] ?? sx;
      const left = own.x + own.w / 2 - (shift[0] ?? 0) + (1 - sx) * centring.e - w / 2;
      const top = own.y + own.h / 2 - (shift[1] ?? 0) + (1 - sy) * centring.f - h / 2;
      tip = tipOf(kind, balloon, { ...target, x: target.x - left, y: target.y - top }, parseSpot(this.getAttribute("from-at")), shape);
    }
    this.tailCovered = speaker !== null && tip === null;
    const next = bubbleShape(kind, balloon, tip, { shape, tail: pick(this, "tail", BUBBLE_TAILS, "long") });
    if (JSON.stringify(next) !== JSON.stringify(this.drawn)) this.drawn = next;
  }

  render() {
    const { outline, dots } = this.drawn;
    return html`<svg aria-hidden="true">
        <path d=${outline}></path>
        ${dots.map((d) => svg`<circle cx=${d.x} cy=${d.y} r=${d.r}></circle>`)}
      </svg>
      <div class="words"><slot></slot></div>`;
  }
}

defineOnce("bang-bubble", BangBubble);
