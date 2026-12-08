import { css } from "lit";
import { BangElement, defineOnce } from "./element.js";

/** The JSON text of the first `bang-theme` child of `root`, or null when there is none. */
export function readThemeJson(root: Element): string | null {
  return root.querySelector(':scope > bang-theme > script[type="application/json"]')?.textContent ?? null;
}

/**
 * The colors and fonts of a deck. Used by `<bang-root theme="custom">`; ignored otherwise. Draws nothing.
 *
 * Every key is optional. Keys left out take the value of the base theme. Colors are `#RGB` or `#RRGGBB` only. `line-strong`, `signal-text` and `focus` are computed from the seeds and cannot be written. Only the first `bang-theme` is used. Contrast below the limits warns and is never corrected.
 *
 * - `base`: `"light"` (default) or `"dark"`.
 * - Colors: `paper`, `surface`, `ink`, `inkMuted`, `line`, `signal`.
 * - `onSignal`: the text colour on signal grounds (`tone="accent"` frames). Defaults to #141414 or #FFFFFF, whichever has the higher APCA contrast with `signal` (white on the default orange). Below 3:1 warns; keep body-size text off accent frames when it is under 4.5:1.
 * - `paperGradient`: `{ "angle": 0-360, "colors": [2 or 3 colors] }`, the ground of every frame.
 * - `coverGradient`: the same shape, the ground of frames that set `ground="cover"`.
 * - `bandGradient`: the same shape, the fill of `<bang-card kind="band">`.
 * - `typography`: `weightText`, `weightHeading` (100-900 in steps of 100), `leadingText`, `leadingHeading` (a 0.8-1.6 multiplier of each size's leading), `trackingText`, `trackingHeading` (em, -0.1 to 0.3). Headings are title and stat; text is text and list.
 * - `cardShadow`: `"none"` (default), `"soft"` or `"lift"`. `soft` shades `<bang-card>` panels inside their edge; `lift` raises them off the ground with a drop shadow and drops their border.
 * - `cardRadius`: the corner radius of `<bang-card>` panels in px, 0-64. Defaults to 12.
 * - `highlight`: one `#RGB` or `#RRGGBB` color, the highlighter of `<mark>`. Defaults to `signal` at 40% opacity.
 * - Fonts (CSS font-family lists): `fontSans`, `fontDisplay`, `fontMono`.
 * - `fontsHref`: a Google Fonts `https://fonts.googleapis.com/css2?...` URL that loads the families.
 * - `fontFiles`: woff2 files in the deck's folder, up to 16, each `{ "family", "src", "weight", "style" }`. `src` is a path relative to the HTML file such as `"fonts/corp-sans-700.woff2"` (no URL, no `..`, no leading `/`). `weight` is 100-900 (default 400) or `[lowest, highest]` for a variable font; `style` is `"normal"` (default) or `"italic"`. Write the family first in `fontSans`, `fontDisplay` or `fontMono`. `ready()` waits for every file and warns about one that cannot be loaded.
 *
 * ```html
 * <bang-root theme="custom">
 *   <bang-theme>
 *     <script type="application/json">
 *       { "base": "dark", "paper": "#0F1B2D", "ink": "#F2F5FA", "signal": "#FFB000" }
 *     </script>
 *   </bang-theme>
 * </bang-root>
 * ```
 *
 * @element bang-theme
 * @slot - A script element of type application/json holding the theme.
 */
export class BangTheme extends BangElement {
  static styles = css`
    :host {
      display: none;
    }
  `;

  render() {
    return null;
  }
}

defineOnce("bang-theme", BangTheme);
