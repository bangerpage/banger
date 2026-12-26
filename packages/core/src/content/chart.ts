import { css, html, type PropertyValues } from "lit";
import { property } from "lit/decorators.js";
import { pickInt, warnOnce } from "../attrs.js";
import { defineOnce, selectorOf, StepAware } from "../element.js";
import { inLanguage } from "../language.js";
import type { ChartEnv, ChartHandle, ChartPointRender } from "./chart-impl.js";
import {
  CHART_POINT_WARNINGS,
  chartPointStepCount,
  chartPointView,
  resolveChartPointMode,
  type ChartPointMode,
  type ChartPointSource,
  type ChartPointView,
} from "./chart-points.js";

type Plain = Record<string, unknown>;

interface ParsedOption {
  text: string;
  option: Plain;
}

/** Everything one draw needs, read at `updated()` so a later step cannot change a draw in progress. */
interface ChartDraw {
  parsed: ParsedOption | null;
  /** The chart has `step-unit` or `highlight-point`. */
  extended: boolean;
  mode: ChartPointMode | null;
  visibleSeries: number;
  truncate: boolean;
  points: ChartPointRender | null;
  env: ChartEnv;
  name: string;
  lang: "ja" | "en";
  /** The chart belongs to the current language, so its point warnings are reported. */
  warn: boolean;
}

const INTEGER = /^-?\d+$/;

/** The theme values `chart-impl.ts` writes into the SVG; a change in any of them needs a new draw. */
const THEME_VARS = [
  "--bang-color-ink",
  "--bang-color-ink-muted",
  "--bang-color-paper",
  "--bang-color-line",
  "--bang-color-line-strong",
  "--bang-color-signal-text",
  "--bang-font-sans",
];

/**
 * A chart drawn from an ECharts option written as JSON in a `script` child. Text size and colors come from the
 * theme, so leave `fontSize` and `color` out of the option.
 *
 * Supported series types are `bar`, `line`, `pie` and `scatter`. Any other type (radar, heatmap, sankey and so on)
 * makes the deck fail with `chart: unsupported series type: <type>`.
 *
 * An option with `baseOption`, `options`, `media` or `timeline` makes the deck fail with `chart: unsupported option key "<key>"`.
 * `link` and `sublink` in a `title` are ignored, because a deck must not open windows.
 *
 * `step` reveals the series one step each:
 *
 * ```html
 * <bang-chart step="1">
 *   <script type="application/json">
 *     {
 *       "xAxis": { "type": "category", "data": ["2024", "2025"] },
 *       "yAxis": { "type": "value" },
 *       "series": [
 *         { "type": "bar", "name": "A", "data": [3, 5] },
 *         { "type": "bar", "name": "B", "data": [2, 6] }
 *       ]
 *     }
 *   </script>
 * </bang-chart>
 * ```
 *
 * With `step-unit="point"`, `step` reveals the bars of one bar series one step each, in category order, and
 * `highlight-point` then highlights one bar on the step after the last bar. The axes and the bars already shown stay
 * where they are with every bar, so step 0 shows the axes and the legend. Four bars from `step="1"` appear on steps 1
 * to 4 and the highlight on step 5; a stop without `steps` runs to step 5.
 *
 * ```html
 * <bang-chart step="1" step-unit="point" highlight-point="2025">
 *   <script type="application/json">
 *     {
 *       "xAxis": { "type": "category", "data": ["2022", "2023", "2024", "2025"] },
 *       "yAxis": { "type": "value" },
 *       "series": [{ "type": "bar", "data": [72, 40, 18, 4], "label": { "show": true, "position": "top" } }]
 *     }
 *   </script>
 * </bang-chart>
 * ```
 *
 * `highlight-point` without `step` and `step-unit` shows every bar with the highlight from the start.
 *
 * `highlight-point` must equal a category name exactly (case, spaces and all); a number category is compared as
 * written by `String(number)`, so the category `2025` matches `highlight-point="2025"` but not `"2025.0"`. A missing
 * value (`null` or `"-"`) keeps its place on the axis and takes no step. Values of 0 and below are bars. When the bar
 * to highlight can be 0 or short, put its label outside (`"position": "top"` or `"right"`).
 *
 * The point options need one `bar` series on a category axis and a value axis, with names and finite values. Without
 * that (several series, `stack`, `dataset`, `encode`, a value axis `min` or `max` that cuts a bar, `startValue`,
 * `scale: true` and so on), a `highlight-point` that matches no category, several categories or a missing value, or a
 * `highlight-point` next to a series `step`, the chart warns and draws as without the attribute (`banger check` lists
 * it). The point drawing never animates.
 *
 * @element bang-chart
 * @slot - A `script` element of type `application/json` holding the option.
 */
export class BangChart extends StepAware {
  static styles = css`
    :host {
      display: block;
      position: relative;
      flex: 1 1 0;
      min-height: 0;
    }
    .chart {
      position: absolute;
      inset: 0;
    }
    .chart-summary {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  `;

  /** The step at which the first series appears; later series follow one step each. Without it all series show. With `step-unit="point"`, the step at which the first bar appears. */
  @property({ type: Number }) step?: number;

  /** `point` makes `step` reveal the bars of one bar series one at a time instead of whole series. */
  @property({ attribute: "step-unit" }) stepUnit?: "point";

  /** A category name: that bar is highlighted after every bar has appeared, or from the start without `step`. */
  @property({ attribute: "highlight-point" }) highlightPoint?: string;

  private handle: Promise<ChartHandle> | null = null;
  private lastKey: string | null = null;
  private observer: ResizeObserver | null = null;
  private drawRevision = 0;

  private firstStep(): number | undefined {
    if (!this.hasAttribute("step")) return undefined;
    if (this.getAttribute("step-unit") === "point") {
      const value = this.getAttribute("step") ?? "";
      const n = Number(value);
      return INTEGER.test(value.trim()) && n >= 1 && n <= 999 ? n : undefined;
    }
    return pickInt(this, "step", 1, 999, 0) || undefined;
  }

  private parsed: { text: string; result: ParsedOption | null } | null = null;

  private parse(): ParsedOption | null {
    const script = this.querySelector(':scope > script[type="application/json"]');
    const text = script?.textContent ?? "";
    if (this.parsed?.text === text) return this.parsed.result;
    let result: ParsedOption | null = null;
    try {
      const option: unknown = JSON.parse(text);
      if (typeof option === "object" && option !== null && !Array.isArray(option)) result = { text, option: option as Plain };
    } catch {
      result = null;
    }
    this.parsed = { text, result };
    return result;
  }

  private seriesOf(option: Plain): unknown[] {
    const series = option.series;
    if (series === undefined) return [];
    return Array.isArray(series) ? series : [series];
  }

  private pointModeCache: { key: string; mode: ChartPointMode } | null = null;

  /** The drawing the attributes select for `parsed`; warns nothing (the draw does). */
  private pointMode(parsed: ParsedOption): ChartPointMode {
    const input = {
      stepPresent: this.hasAttribute("step"),
      firstStep: this.firstStep(),
      stepUnit: this.getAttribute("step-unit"),
      highlightPoint: this.getAttribute("highlight-point"),
    };
    const key = JSON.stringify([parsed.text, this.getAttribute("step"), input.stepUnit, input.highlightPoint]);
    if (this.pointModeCache?.key === key) return this.pointModeCache.mode;
    const mode = resolveChartPointMode(parsed.option, this.seriesOf(parsed.option), input);
    this.pointModeCache = { key, mode };
    return mode;
  }

  private renderMode(): Extract<ChartPointMode, { kind: "steps" | "static" }> | null {
    const parsed = this.parse();
    if (!parsed) return null;
    const mode = this.pointMode(parsed);
    return mode.kind === "legacy" ? null : mode;
  }

  /** Number of series currently drawn. */
  get visibleSeries(): number {
    const parsed = this.parse();
    if (!parsed) return 0;
    if (this.renderMode()) return 1;
    const total = this.seriesOf(parsed.option).length;
    const step = this.firstStep();
    return step === undefined ? total : Math.min(Math.max(this.frameStep - step + 1, 0), total);
  }

  /** Whether the chart animates; false when exporting, when motion is off (the viewer's system, the deck's `motion`, the `m` key, the presenter window), and for the point drawing. */
  get animationEnabled(): boolean {
    if (this.renderMode()) return false;
    return !this.env().exportMode && !this.env().reducedMotion;
  }

  get stepCount(): number {
    const mode = this.renderMode();
    if (mode) return chartPointStepCount(mode);
    const step = this.firstStep();
    const parsed = this.parse();
    if (step === undefined || !parsed) return 0;
    return step + this.seriesOf(parsed.option).length - 1;
  }

  private env(): ChartEnv {
    return {
      exportMode: this.closest("bang-root")?.getAttribute("data-mode") === "export",
      // bang-root sets this inherited value to none whenever it holds motion still.
      reducedMotion:
        window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
        getComputedStyle(this).getPropertyValue("--bang-roadmap-transition").trim() === "none",
    };
  }

  private themeKey(): string {
    const style = getComputedStyle(this);
    return THEME_VARS.map((name) => style.getPropertyValue(name).trim()).join("|");
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.observer = new ResizeObserver(() => {
      const pending = this.handle;
      void pending
        ?.then((h) => {
          if (pending === this.handle && this.isConnected) h.resize();
        })
        .catch(() => undefined);
    });
    this.observer.observe(this);
    // Lit skips updated() on re-attach, but disconnectedCallback disposed the chart.
    if (this.hasUpdated && !this.handle) this.requestUpdate();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.observer?.disconnect();
    this.observer = null;
    void this.handle?.then((h) => h.dispose()).catch(() => undefined);
    this.handle = null;
    this.lastKey = null;
    this.drawRevision++;
  }

  private snapshot(): { draw: ChartDraw; key: string } {
    const parsed = this.parse();
    const extended = this.hasAttribute("step-unit") || this.hasAttribute("highlight-point");
    const mode = parsed && extended ? this.pointMode(parsed) : null;
    const visibleSeries = this.visibleSeries;
    const renderMode = mode && mode.kind !== "legacy" ? mode : null;
    const view = renderMode ? chartPointView(renderMode, this.frameStep) : null;
    const points = renderMode && view ? { source: renderMode.source, view, stepped: renderMode.kind === "steps" } : null;
    const label = this.getAttribute("aria-label")?.trim();
    const lang = (this.closest("[lang]")?.getAttribute("lang") ?? "").toLowerCase().split("-")[0] === "ja" ? "ja" : "en";
    const name = label ? label : lang === "ja" ? "棒グラフ" : "Bar chart";
    const draw: ChartDraw = {
      parsed,
      extended,
      mode,
      visibleSeries,
      truncate: !points && this.firstStep() !== undefined,
      points,
      env: this.env(),
      name,
      lang,
      warn: inLanguage(this),
    };
    if (!parsed) return { draw, key: "invalid" };
    if (!extended) return { draw, key: `${visibleSeries}|${this.themeKey()}|${parsed.text}` };
    const viewer = this.closest("bang-root")?.getAttribute("lang") ?? "";
    const key = JSON.stringify([
      mode?.kind,
      parsed.text,
      view?.visible ?? null,
      view?.highlightIndex ?? null,
      viewer,
      lang,
      name,
      mode?.warning ?? null,
      visibleSeries,
      draw.warn,
      this.themeKey(),
    ]);
    return { draw, key };
  }

  protected updated(changed: PropertyValues): void {
    super.updated(changed);
    const { draw, key } = this.snapshot();
    if (key === this.lastKey) return;
    this.lastKey = key;
    const revision = ++this.drawRevision;
    const done = this.draw(draw, revision);
    done.catch(() => undefined);
    this.renderDone = done;
  }

  private current(revision: number): boolean {
    return revision === this.drawRevision && this.isConnected;
  }

  private async draw(snapshot: ChartDraw, revision: number): Promise<void> {
    const { parsed, mode, points } = snapshot;
    if (!parsed) throw new Error("chart option JSON could not be parsed");
    const container = this.renderRoot.querySelector<HTMLElement>(".chart");
    if (!container) throw new Error("chart container is missing");
    const { createChart, validateChartOption } = await import("./chart-impl.js");
    if (!this.current(revision)) return;
    if (snapshot.extended) {
      try {
        validateChartOption(parsed.option, true);
      } catch (error) {
        this.updatePointSummary(null, null, snapshot.name, snapshot.lang);
        throw error;
      }
      if (mode?.warning && snapshot.warn) {
        warnOnce(mode.warning, `[banger] ${selectorOf(this)}: ${CHART_POINT_WARNINGS[mode.warning]}`, this);
      }
    }
    let pending: ReturnType<typeof createChart>;
    let handle: Awaited<ReturnType<typeof createChart>>;
    try {
      pending = this.handle ??= createChart(container, parsed.text);
      handle = await pending;
    } catch (error) {
      if (!points) throw error;
      this.updatePointSummary(null, null, snapshot.name, snapshot.lang);
      throw new Error("chart: point rendering failed");
    }
    if (!this.current(revision) || pending !== this.handle) return;
    const option = structuredClone(parsed.option);
    if (!points) {
      this.updatePointSummary(null, null, snapshot.name, snapshot.lang);
      if (snapshot.truncate) option.series = this.seriesOf(option).slice(0, snapshot.visibleSeries);
      await handle.render(option, snapshot.env);
      return;
    }
    try {
      await handle.render(option, snapshot.env, points);
    } catch {
      this.updatePointSummary(null, null, snapshot.name, snapshot.lang);
      throw new Error("chart: point rendering failed");
    }
    if (!this.current(revision)) return;
    this.updatePointSummary(points.source, points.view, snapshot.name, snapshot.lang);
  }

  /** Shows the point drawing to assistive technology as one image described by the bars on screen; null hides it. */
  private updatePointSummary(source: ChartPointSource | null, view: ChartPointView | null, name: string, lang: string): void {
    const chart = this.renderRoot.querySelector(".chart");
    const summary = this.renderRoot.querySelector<HTMLElement>(".chart-summary");
    if (!chart || !summary) return;
    if (!source || !view) {
      chart.removeAttribute("aria-hidden");
      summary.hidden = true;
      for (const attr of ["role", "aria-label", "aria-description"]) summary.removeAttribute(attr);
      return;
    }
    const ja = lang === "ja";
    const parts: string[] = [];
    for (let i = 0; i < source.values.length && parts.length < view.visible; i++) {
      const value = source.values[i];
      if (value === null) continue;
      const mark = i === view.highlightIndex ? (ja ? "（強調）" : " (highlighted)") : "";
      parts.push(`${source.categories[i]}: ${String(value)}${mark}`);
    }
    const description =
      parts.length === 0 ? (ja ? "表示中の棒はありません" : "No bars are visible.") : parts.join(ja ? "、" : ", ");
    chart.setAttribute("aria-hidden", "true");
    summary.hidden = false;
    summary.setAttribute("role", "img");
    summary.setAttribute("aria-label", name);
    summary.setAttribute("aria-description", description);
  }

  render() {
    return html`<div class="chart"></div>
      <div class="chart-summary" hidden></div>`;
  }
}

defineOnce("bang-chart", BangChart);
