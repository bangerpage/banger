import { css, html } from "lit";
import { property } from "lit/decorators.js";
import { MOTIONS, pickInt, pickOptional, warnOnce } from "./attrs.js";
import { BangElement, defineOnce } from "./element.js";
import { notesText } from "./notes.js";
import { parseRegion, type StopModel } from "./state.js";

const MAX_STEPS = 999;

/**
 * A point where the camera stops: a whole frame, an element or a region of a frame, or the overview.
 *
 * ```html
 * <bang-root>
 *   <bang-frame id="intro"><bang-text data-step="1">Detail</bang-text></bang-frame>
 *   <bang-path>
 *     <bang-stop frame="intro" steps="1"><bang-notes>Say hello</bang-notes></bang-stop>
 *   </bang-path>
 * </bang-root>
 * ```
 *
 * @element bang-stop
 * @slot - An optional `bang-notes` element.
 */
export class BangStop extends BangElement {
  static styles = css`
    :host {
      display: none;
    }
  `;

  /** The `id` of the `bang-frame` to show. */
  @property() frame?: string;

  /**
   * The `id` of an element inside the frame (a card, a column) to fill the screen with. The camera follows the
   * element's box, so it stays right when the layout changes. Wins over `region`.
   */
  @property({ attribute: "focus" }) focusId?: string;

  /** Part of the frame to fill the screen with, as "x,y,w,h" fractions from 0 to 1. */
  @property() region?: string;

  /** Show every frame instead of one. */
  @property({ type: Boolean }) overview = false;

  /**
   * How many of the frame's steps are revealed by the end of this stop, counted from the frame's step 0, not
   * added to the previous stop: two stops that each reveal one more step are `steps="1"` and `steps="2"`. Without it,
   * the first stop on a frame takes as many steps as the frame's content asks for (`data-step`, and the `step` of
   * lists and charts), and later stops on that frame take none.
   */
  @property({ type: Number }) steps?: number;

  /**
   * The camera's motion as it arrives at this stop: `smooth`, `swift` or `none` (`none` cuts). Without it the stop follows
   * the `motion` of `bang-root`. Only the camera's arrival changes; the fade of revealed steps and of the focus spotlight
   * stays as the `motion` of `bang-root` sets it. The viewer's `m` key wins over it, and a viewer whose system asks for
   * reduced motion, export, snap, check, PDF and the presenter window never animate.
   */
  @property() motion?: "smooth" | "swift" | "none";

  /**
   * The part of the time axis the `bang-roadmap` of the frame shows at this stop: a unit (`2028-Q1`, `2028-03`, `2028`,
   * `7`), two units joined by `/` with both included (`2028-Q2/2028-Q3`, `1/4`), or the `id` of a `bang-period`. The
   * roadmap slides and stretches only its time axis; the lane names and the text size stay. Without it the whole range
   * shows. A later stop on the frame without `window` shows the whole range again. Works on `frame`, `region` and `focus`
   * stops; an overview has no window.
   */
  @property() window?: string;

  render() {
    return html`<slot></slot>`;
  }
}

defineOnce("bang-stop", BangStop);

/** `auto` is true when the stop has no `steps` attribute; the root then fills `steps` in from the frame's content. */
export function readStop(el: Element, language = ""): { stop: StopModel; notes: string; auto: boolean } {
  const notesEls = [...el.children].filter((c) => c.localName === "bang-notes");
  const want = language.toLowerCase();
  const notesEl =
    (want ? notesEls.find((c) => (c.getAttribute("lang") ?? "").toLowerCase() === want) : undefined) ??
    (want ? notesEls.find((c) => !c.getAttribute("lang")) : undefined) ??
    notesEls[0];
  const notes = notesEl ? notesText(notesEl) : "";
  const auto = !el.hasAttribute("steps");
  const steps = pickInt(el, "steps", 0, MAX_STEPS, 0);
  const frame = el.getAttribute("frame") ?? undefined;
  const motion = pickOptional(el, "motion", MOTIONS);
  const rawWindow = el.getAttribute("window");
  const m = { ...(motion ? { motion } : {}), ...(rawWindow !== null ? { window: rawWindow.trim() } : {}) };
  if (el.hasAttribute("overview") || frame === undefined) {
    if (!el.hasAttribute("overview")) {
      warnOnce("stop-no-frame", "[banger] <bang-stop> has neither frame nor overview; treated as overview");
    }
    return { stop: { kind: "overview", steps, ...m }, notes, auto: false };
  }
  const focus = el.getAttribute("focus")?.trim();
  if (focus) return { stop: { kind: "focus", frame, focus, steps, ...m }, notes, auto };
  const rawRegion = el.getAttribute("region");
  if (rawRegion !== null) {
    const region = parseRegion(rawRegion);
    if (region) return { stop: { kind: "region", frame, region, steps, ...m }, notes, auto };
    warnOnce(`region|${rawRegion}`, `[banger] <bang-stop region="${rawRegion}"> is not a valid region; showing the whole frame`);
  }
  return { stop: { kind: "frame", frame, steps, ...m }, notes, auto };
}
