import { css, html, unsafeCSS, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import { ifDefined } from "lit/directives/if-defined.js";
import { pick, pickInt, SIZES, warnOnce } from "../attrs.js";
import { FADED_OPACITY, loadFonts } from "../base-style.js";
import { defineOnce, selectorOf, StepAware } from "../element.js";
import { OVERFLOW_TOLERANCE_PX } from "../free-check.js";
import { parseLanguages } from "../language.js";
import type { CodeToken } from "./code-impl.js";
import {
  canonicalSyntax,
  gutterOf,
  langLooksLikeSyntax,
  normalizeCode,
  resolveCode,
  SYNTAX_COLORS,
  SYNTAX_NAMES,
  syntaxColorCss,
} from "./code-lines.js";
import { PENDING_VALUES, parseStages, stageOf, stageStates, stepsOf } from "./stage.js";

const TOKEN_CSS = Object.entries(SYNTAX_COLORS)
  .map(([kind, color]) => `[data-t="${kind}"] { color: ${syntaxColorCss(color)}; }`)
  .join("\n");

/**
 * Code shown in the theme's colors, with the lines to look at moving from step to step. Write the code in a `script`
 * child of type `text/plain`: `<` and `&` need no escaping, leading and trailing blank lines and the common indent are
 * dropped. The code cannot contain `</script`; write `<\/script` and it is shown as `</script`.
 *
 * `syntax` names the programming language: `typescript`, `javascript`, `json`, `bash`, `html`, `css`, `python`, `go`,
 * `rust`, `sql`, `yaml`, `markdown` or `diff`, or the aliases `ts`, `js`, `sh`, `py`, `md` and `yml`. Without it, or
 * with `text`, the code is drawn without syntax colors. Colors follow the theme; never write color codes. `lang` is
 * the page language of a multilingual deck, not the syntax.
 *
 * `focus` lists the lines to look at, one stage per `|`; each stage is line numbers and ranges (`3`, `2-5`) separated
 * by commas or spaces. `step` is the step at which the first stage shows; each following step moves to the next
 * stage, and the lines outside the stage fade. Before `step`, lines named by a stage follow `pending` (hidden by
 * default) and the other lines are plain. `pending` decides how the lines that a later stage names look until then:
 * `hide` keeps their place empty, `fade` shows them faintly. A line named by no stage is context: it stays plain
 * before the first stage and fades once the stages begin. `add` and `del` mark lines with a `+` or `-` and a light
 * ground; they do not move with the steps.
 *
 * ```html
 * <bang-code syntax="typescript" numbers step="1" focus="1-2|4|6-8" add="4" del="6">
 *   <script type="text/plain">
 *     const a = 1;
 *     const b = 2;
 *
 *     const sum = a + b;
 *
 *     // before
 *     console.log(a);
 *     console.log(b);
 *   </script>
 * </bang-code>
 * ```
 *
 * For a multilingual deck, put a sibling `bang-code` with `lang` for each language whose comments differ.
 *
 * @element bang-code
 * @slot - A `script` element of type `text/plain` holding the code.
 */
export class BangCode extends StepAware {
  static styles = css`
    :host {
      display: block;
      box-sizing: border-box;
      padding: var(--bang-space-4);
      border: var(--bang-border-hairline, 1px) solid var(--bang-color-line);
      border-radius: var(--bang-radius-m);
      background: var(--bang-color-surface);
      color: var(--bang-color-ink);
      font-family: var(--bang-font-mono);
      line-height: 1.5;
      tab-size: 2;
    }
    .code {
      overflow: hidden;
    }
    .line {
      display: block;
      white-space: pre;
      min-height: 1.5em;
      transition: opacity var(--bang-duration-fast, 200ms), visibility var(--bang-duration-fast, 200ms);
    }
    .line::before {
      content: attr(data-gutter);
      color: var(--bang-color-ink-muted);
    }
    .line[data-state="faded"] {
      opacity: ${unsafeCSS(String(FADED_OPACITY))};
    }
    /* The base style sets the variable to hidden except in export, where snap, check and PDF measure the lines. */
    .line[data-state="hidden"] {
      opacity: 0;
      visibility: var(--bang-later-visibility, inherit);
    }
    .line[data-mark="add"] {
      background: color-mix(in srgb, var(--bang-color-signal-text) 12%, transparent);
    }
    .line[data-mark="del"] {
      background: color-mix(in srgb, var(--bang-color-ink-muted) 16%, transparent);
    }
    ${unsafeCSS(TOKEN_CSS)}
  `;

  /** The programming language of the code, such as `typescript`; the default `text` draws it without colors. */
  @property() syntax = "text";

  /** Text size. */
  @property() size: "xs" | "s" | "m" | "l" | "xl" | "2xl" = "xs";

  /** Show line numbers on the left. */
  @property({ type: Boolean }) numbers = false;

  /** The step at which the first stage of `focus` shows; later stages follow one step each. */
  @property({ type: Number }) step?: number;

  /** The lines to look at, one stage per `|`: line numbers and ranges such as `1-2|4|6-8`. */
  @property({ attribute: "focus" }) focusLines = "";

  /** What the lines of a later stage look like until it comes, together with `focus`: `hide` keeps them invisible, `fade` shows them faintly. */
  @property() pending: "hide" | "fade" = "hide";

  /** Lines to mark as added, such as `3-4`. */
  @property({ attribute: "add" }) addLines = "";

  /** Lines to mark as deleted, such as `6`. */
  @property({ attribute: "del" }) delLines = "";

  @state() private tokens: { key: string; lines: CodeToken[][] } | null = null;

  private scriptText: string | null = null;
  private lines: string[] = [];
  private lastKey: string | null = null;
  private observer: ResizeObserver | null = null;
  private fitPrinted = false;

  private firstStep(): number | undefined {
    return this.hasAttribute("step") ? pickInt(this, "step", 1, 999, 0) || undefined : undefined;
  }

  get stepCount(): number {
    return stepsOf(this.firstStep(), parseStages(this.getAttribute("focus"))?.length ?? 0);
  }

  private syntaxName() {
    return canonicalSyntax(pick(this, "syntax", SYNTAX_NAMES, "text"));
  }

  private keyOf(): string {
    return `${this.syntaxName()}\0${this.lines.join("\n")}`;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.observer = new ResizeObserver(() => this.checkFit());
    this.observer.observe(this);
    this.checkFit();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.observer?.disconnect();
    this.observer = null;
  }

  protected willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    const text = this.querySelector(':scope > script[type="text/plain"]')?.textContent ?? "";
    if (text === this.scriptText) return;
    this.scriptText = text;
    this.lines = normalizeCode(text);
  }

  protected updated(changed: PropertyValues): void {
    super.updated(changed);
    const key = this.keyOf();
    if (key === this.lastKey) return;
    this.lastKey = key;
    const done = this.highlight(key);
    done.catch(() => undefined);
    this.renderDone = done;
  }

  private async highlight(key: string): Promise<void> {
    const syntax = this.syntaxName();
    const code = this.lines.join("\n");
    let lines: CodeToken[][] | null = null;
    if (syntax !== "text" && code !== "") {
      const { tokenize } = await import("./code-impl.js");
      lines = await tokenize(code, syntax);
    }
    await loadFonts(code, 10000);
    if (this.lastKey !== key) return;
    this.tokens = lines === null ? null : { key, lines };
    await this.updateComplete;
    this.checkFit();
  }

  /** Prints a cut line once. Only `layoutWarnings` reaches `ready()`: a width measured before the web font arrives is not final. */
  private checkFit(): void {
    if (this.fitPrinted) return;
    for (const message of this.layoutWarnings()) {
      this.fitPrinted = true;
      console.warn(`[banger] ${message}`);
    }
  }

  /** The line that is cut off on the layout as it is now, if any. */
  layoutWarnings(): string[] {
    if (this.offsetWidth === 0) return [];
    const box = this.renderRoot.querySelector<HTMLElement>(".code");
    if (!box) return [];
    let widest = 0;
    let at = 0;
    box.querySelectorAll<HTMLElement>(".line").forEach((line, i) => {
      if (line.scrollWidth > widest) {
        widest = line.scrollWidth;
        at = i + 1;
      }
    });
    const over = widest - box.clientWidth;
    if (over <= OVERFLOW_TOLERANCE_PX) return [];
    return [
      `${selectorOf(this)}: line ${at} is ${Math.round(over)}px wider than the box and is cut off; shorten the line or use a smaller size`,
    ];
  }

  render() {
    const size = pick(this, "size", SIZES, "xs");
    const pending = pick(this, "pending", PENDING_VALUES, "hide");
    const selector = selectorOf(this);
    const lang = this.getAttribute("lang");
    const languages = parseLanguages(this.closest("bang-root")?.getAttribute("languages") ?? null).languages;
    if (lang !== null && langLooksLikeSyntax(lang, languages)) {
      warnOnce(`code|lang|${selector}`, `[banger] ${selector}: lang is the page language; write syntax="${lang.toLowerCase()}"`);
    }
    const count = this.lines.length;
    const resolved = resolveCode({
      lineCount: count,
      focus: this.getAttribute("focus"),
      add: this.getAttribute("add"),
      del: this.getAttribute("del"),
      step: this.firstStep(),
      pending,
    });
    const problems = count === 0 ? ['write the code in a <script type="text/plain"> child', ...resolved.problems] : resolved.problems;
    for (const problem of problems) warnOnce(`code|${selector}|${problem}`, `[banger] ${selector}: ${problem}`);
    const zeroBased = resolved.stages.map((stage) => new Set([...stage].map((n) => n - 1)));
    const states = stageStates(count, zeroBased, stageOf(this.frameStep, this.firstStep(), zeroBased.length), pending);
    const digits = String(count).length;
    const numbers = this.hasAttribute("numbers");
    const marks = resolved.add.size > 0 || resolved.del.size > 0;
    const tokens = this.tokens?.key === this.keyOf() && this.tokens.lines.length === count ? this.tokens.lines : null;
    return html`<style>
        :host { font-size: var(--bang-size-${size}); }
      </style><div class="code">${this.lines.map((text, i) => {
        const n = i + 1;
        const mark = resolved.add.has(n) ? "add" : resolved.del.has(n) ? "del" : null;
        const parts: CodeToken[] = tokens?.[i] ?? (text === "" ? [] : [{ text, kind: null }]);
        return html`<span class="line" data-state=${states[i] ?? "lit"} data-mark=${ifDefined(mark ?? undefined)} data-gutter=${ifDefined(gutterOf(n, digits, numbers, mark, marks) ?? undefined)}>${parts.length === 0 ? html`<br />` : parts.map((t) => (t.kind === null ? t.text : html`<span data-t=${t.kind}>${t.text}</span>`))}</span>`;
      })}</div>`;
  }
}

defineOnce("bang-code", BangCode);
