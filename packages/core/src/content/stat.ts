import { css, html } from "lit";
import { property } from "lit/decorators.js";
import { DISPLAY_SIZES, pick, SIZES, TONES, warnOnce } from "../attrs.js";
import { BangElement, defineOnce } from "../element.js";

/**
 * A large number with a caption.
 *
 * ```html
 * <bang-stat value="1,200" label="members"></bang-stat>
 * ```
 *
 * @element bang-stat
 */
export class BangStat extends BangElement {
  static styles = css`
    :host {
      display: block;
    }
    .value {
      font-family: var(--bang-font-display);
      font-weight: var(--bang-heading-weight, 800);
      letter-spacing: var(--bang-heading-tracking, -0.03em);
    }
    .label {
      font-family: var(--bang-font-sans);
      color: var(--bang-tone-muted);
    }
  `;

  /** Required. The number or short text to show. */
  @property() value?: string;

  /** Caption under the value. */
  @property() label?: string;

  /** Size of the caption. Raise it when a large value sits next to body text and the caption reads too small. */
  @property({ attribute: "label-size" }) labelSize: "xs" | "s" | "m" | "l" | "xl" | "2xl" = "xs";

  /** Size of the value. */
  @property() size: "xs" | "s" | "m" | "l" | "xl" | "2xl" | "3xl" | "4xl" = "xl";

  /** Color of the value. */
  @property() tone: "default" | "muted" | "accent" = "default";

  render() {
    const size = pick(this, "size", DISPLAY_SIZES, "xl");
    const tone = pick(this, "tone", TONES, "default");
    const labelSize = pick(this, "label-size", SIZES, "xs");
    const value = this.getAttribute("value");
    if (value === null) warnOnce("stat|value", "[banger] <bang-stat> needs a value attribute");
    return html`<style>
        .value { font-size: var(--bang-size-${size}); line-height: calc(var(--bang-leading-${size}) * var(--bang-heading-leading-scale, 1)); color: var(--bang-tone-${tone}); }
        .label { font-size: var(--bang-size-${labelSize}); line-height: var(--bang-leading-text-${labelSize}); }
      </style><div class="value">${value ?? ""}</div>${this.label ? html`<div class="label">${this.label}</div>` : ""}`;
  }
}

defineOnce("bang-stat", BangStat);
