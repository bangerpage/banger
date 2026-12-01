import { css, html, type PropertyValues } from "lit";
import { property } from "lit/decorators.js";
import { pick, pickInt, warnOnce } from "../attrs.js";
import { FADED_OPACITY, loadFonts } from "../base-style.js";
import { defineOnce, selectorOf, StepAware } from "../element.js";
import { MIN_SEEN_PX } from "../seen-check.js";
import type { DiagramRender } from "./diagram-impl.js";
import { edgeState, PENDING_VALUES, parseStages, type StageState, stageOf, stageStates, stepsOf } from "./stage.js";

const TEXT_SAMPLE = 200;
const SIZE_TOLERANCE_PX = 0.5;

/**
 * A diagram written as text in mermaid syntax, drawn in the theme's colors and font. Write the diagram in a `script`
 * child of type `text/mermaid`; `<` and `&` need no escaping, but the diagram cannot contain `</script`.
 *
 * Flowchart, sequenceDiagram, classDiagram and stateDiagram-v2 are checked against the theme's colors and text size.
 * Other diagram types are drawn too, but nothing promises their colors suit the theme (the attribute rows of an
 * er diagram, the slice colors of a pie), and their text size is mermaid's own, so `banger check` may warn about it.
 * The diagram shrinks to fit the box and is never enlarged. Never write color codes or `style` in the diagram.
 *
 * `focus` works on flowcharts only: list node ids, one stage per `|`, separated by commas or spaces, such as
 * `A B|C`. `step` is the step at which the first stage shows; each following step moves to the next stage. A node
 * of the current stage is lit, an edge is lit only when both its ends are, and what is outside the stage fades.
 * `pending` decides how the nodes of a later stage look until it comes: `hide` keeps them invisible, `fade` shows
 * them faintly. A node named by no stage is context: it stays plain before the first stage and fades once the stages
 * begin. On any other diagram `focus` is ignored with a warning and the whole diagram is shown.
 *
 * The `img:` shape loads an image from a URL and is not supported. `click` does nothing; a diagram never opens
 * links or windows. Only the `journey` type draws its labels in `foreignObject`; the others are plain SVG, so the
 * text stays text in a PDF. For a multilingual deck, put a sibling `bang-diagram` with `lang` for each language.
 *
 * ```html
 * <bang-diagram step="1" focus="A|B C|D">
 *   <script type="text/mermaid">
 *     flowchart LR
 *       A[Write] --> B[Check]
 *       A --> C[Preview]
 *       B --> D[Publish]
 *       C --> D
 *   </script>
 * </bang-diagram>
 * ```
 *
 * @element bang-diagram
 * @slot - A `script` element of type `text/mermaid` holding the diagram.
 */
export class BangDiagram extends StepAware {
  static styles = css`
    :host {
      display: block;
      position: relative;
      flex: 1 1 0;
      min-height: 0;
    }
    .view {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
    }
    svg {
      display: block;
      max-width: 100%;
      max-height: 100%;
    }
    [data-state="faded"] {
      opacity: ${FADED_OPACITY};
    }
    [data-state="hidden"] {
      opacity: 0;
    }
    g[data-state],
    path[data-state] {
      transition: opacity var(--bang-duration-fast, 200ms);
    }
  `;

  /** The step at which the first stage of `focus` shows; later stages follow one step each. */
  @property({ type: Number }) step?: number;

  /** The nodes to look at in a flowchart, one stage per `|`: node ids such as `A B|C`. */
  @property({ attribute: "focus" }) focusNodes = "";

  /** What the nodes of a later stage look like until it comes, together with `focus`: `hide` keeps them invisible, `fade` shows them faintly. */
  @property() pending: "hide" | "fade" = "hide";

  private lastKey: string | null = null;
  private drawn: DiagramRender | null = null;
  private observer: ResizeObserver | null = null;

  private firstStep(): number | undefined {
    return this.hasAttribute("step") ? pickInt(this, "step", 1, 999, 0) || undefined : undefined;
  }

  get stepCount(): number {
    return stepsOf(this.firstStep(), parseStages(this.getAttribute("focus"))?.length ?? 0);
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.observer = new ResizeObserver(() => this.checkSize());
    this.observer.observe(this);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.observer?.disconnect();
    this.observer = null;
  }

  protected updated(changed: PropertyValues): void {
    super.updated(changed);
    const text = this.querySelector(':scope > script[type="text/mermaid"]')?.textContent ?? "";
    const key = `${text}\0${this.hasAttribute("focus")}`;
    if (key !== this.lastKey) {
      this.lastKey = key;
      const done = this.draw(key, text);
      done.catch(() => undefined);
      this.renderDone = done;
    }
    this.applyStates();
  }

  private async draw(key: string, text: string): Promise<void> {
    if (text.trim() === "") throw new Error('mermaid: write the diagram in a <script type="text/mermaid"> child');
    const { renderDiagram } = await import("./diagram-impl.js");
    await loadFonts(text, 10000);
    const result = await renderDiagram(this, text, this.hasAttribute("focus"));
    if (this.lastKey !== key) return;
    this.renderRoot.querySelector(".view")?.replaceChildren(result.svg);
    this.drawn = result;
    this.warnFocus(result);
    this.applyStates();
    this.checkSize();
  }

  private warnFocus(result: DiagramRender): void {
    const selector = selectorOf(this);
    const stages = parseStages(this.getAttribute("focus"));
    const warn = (message: string) => warnOnce(`diagram|${selector}|${message}`, `[banger] ${selector}: ${message}`);
    if (stages === null) {
      if (this.hasAttribute("step")) warn("step has no effect without focus; it is ignored");
      return;
    }
    if (!result.type.startsWith("flowchart")) {
      warn(`focus works on flowcharts only; this diagram is a ${result.type}, so it is shown in full`);
      return;
    }
    if (this.firstStep() === undefined && stages.length > 1) {
      warn(`focus has ${stages.length} steps but there is no step attribute; only the last one is shown`);
    }
    const known = new Set(result.nodes.map((n) => n.id));
    for (const id of new Set(stages.flat())) {
      if (!known.has(id)) warn(`focus names "${id}", which is not a node of this diagram; it is ignored`);
    }
  }

  private applyStates(): void {
    const drawn = this.drawn;
    if (!drawn || drawn.nodes.length === 0) return;
    const index = new Map(drawn.nodes.map((n, i) => [n.id, i]));
    const stages = (parseStages(this.getAttribute("focus")) ?? []).map(
      (tokens) => new Set(tokens.flatMap((t) => (index.has(t) ? [index.get(t) as number] : []))),
    );
    const pending = pick(this, "pending", PENDING_VALUES, "hide");
    const states = stageStates(drawn.nodes.length, stages, stageOf(this.frameStep, this.firstStep(), stages.length), pending);
    const stateOf = new Map<string, StageState>();
    drawn.nodes.forEach((n, i) => {
      const state = states[i] ?? "lit";
      n.el.setAttribute("data-state", state);
      stateOf.set(n.id, state);
    });
    for (const edge of drawn.edges) {
      const a = stateOf.get(edge.start);
      const b = stateOf.get(edge.end);
      const state = a && b ? edgeState(a, b) : "lit";
      edge.el?.setAttribute("data-state", state);
      edge.label?.setAttribute("data-state", state);
    }
  }

  private checkSize(): void {
    const drawn = this.drawn;
    if (!drawn || this.offsetWidth === 0) return;
    const { svg, viewBox } = drawn;
    const style = getComputedStyle(svg);
    const w = parseFloat(style.width);
    const h = parseFloat(style.height);
    if (!(w > 0) || !(h > 0) || !(viewBox.w > 0) || !(viewBox.h > 0)) return;
    const scale = Math.min(w / viewBox.w, h / viewBox.h);
    let smallest = Infinity;
    const texts = svg.querySelectorAll("text");
    for (let i = 0; i < Math.min(texts.length, TEXT_SAMPLE); i++) {
      const size = parseFloat(getComputedStyle(texts[i] as Element).fontSize);
      if (size > 0) smallest = Math.min(smallest, size);
    }
    if (!Number.isFinite(smallest)) return;
    const px = smallest * scale;
    if (px >= MIN_SEEN_PX - SIZE_TOLERANCE_PX) return;
    const selector = selectorOf(this);
    warnOnce(
      `diagram|size|${selector}`,
      `[banger] ${selector}: the diagram text is about ${Math.round(px)}px on a 1920x1080 frame, under the ${MIN_SEEN_PX}px that reads; use fewer nodes, shorter labels or a bigger box`,
    );
  }

  render() {
    return html`<div class="view"></div>`;
  }
}

defineOnce("bang-diagram", BangDiagram);
