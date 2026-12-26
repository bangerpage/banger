import { BarChart, LineChart, PieChart, ScatterChart } from "echarts/charts";
import { DatasetComponent, GridComponent, LegendComponent, TitleComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { loadFonts } from "../base-style.js";
import { chromaDistance, contrastRatio, parseHex } from "../theme/color.js";
import type { ChartPointSource, ChartPointView } from "./chart-points.js";

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  ScatterChart,
  GridComponent,
  LegendComponent,
  DatasetComponent,
  TitleComponent,
  SVGRenderer,
]);

/** Series types registered above; ECharts renders any other type as an empty chart without an error. */
export const SUPPORTED_SERIES_TYPES = ["bar", "line", "pie", "scatter"];

const CHART_FONT_SIZE = 28;
const FONTS_TIMEOUT_MS = 10000;

type Plain = Record<string, unknown>;

export interface ChartEnv {
  exportMode: boolean;
  /** Motion is off for the viewer: the system's setting, the deck's `motion`, the `m` key or the presenter window. */
  reducedMotion: boolean;
}

/** The bars to draw for the point options: which show and which one is highlighted. */
export interface ChartPointRender {
  source: ChartPointSource;
  view: ChartPointView;
  /** True when bars appear by step (`step-unit="point"`), false for a highlight shown from the start. */
  stepped: boolean;
}

/** Which parts of a bar's label the author styled; the highlight leaves those alone. */
export interface AuthoredLabel {
  colors: boolean;
  font: boolean;
}

export interface ChartHandle {
  /** Resolves when drawing (and the animation, if enabled) is complete. With `points` it draws without animation. */
  render(option: Plain, env: ChartEnv, points?: ChartPointRender): Promise<void>;
  resize(): void;
  dispose(): void;
}

const isPlain = (value: unknown): value is Plain =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asList = (value: unknown): Plain[] => (Array.isArray(value) ? value : [value]).filter(isPlain);

/** Keys ECharts reads to swap in whole options (timeline, media queries); the checks and theme defaults only see the top level. */
export const UNSUPPORTED_OPTION_KEYS = ["baseOption", "options", "media", "timeline"];

/** The first top-level key in {@link UNSUPPORTED_OPTION_KEYS} that the option has, or null. */
export function unsupportedOptionKey(option: Plain): string | null {
  return UNSUPPORTED_OPTION_KEYS.find((key) => key in option) ?? null;
}

/** The first series `type` that is not registered, or null. */
export function unsupportedSeriesType(option: Plain): string | null {
  for (const series of asList(option.series)) {
    const type = series.type;
    if (typeof type === "string" && !SUPPORTED_SERIES_TYPES.includes(type)) return type;
  }
  return null;
}

/** Fills only the keys the author left out, recursing into plain objects. */
function fillDefaults(target: Plain, defaults: Plain): void {
  for (const [key, value] of Object.entries(defaults)) {
    const current = target[key];
    if (current === undefined) target[key] = structuredClone(value);
    else if (isPlain(current) && isPlain(value)) fillDefaults(current, value);
  }
}

/** Throws the fixed failure for an option key that swaps whole options or an unregistered series type. */
export function validateChartOption(option: Plain, redactType = false): void {
  const key = unsupportedOptionKey(option);
  if (key !== null) throw new Error(`chart: unsupported option key "${key}"`);
  const type = unsupportedSeriesType(option);
  if (type !== null) throw new Error(redactType ? "chart: unsupported series type" : `chart: unsupported series type: ${type}`);
}

export function resolveVar(el: Element, name: string): string {
  return getComputedStyle(el).getPropertyValue(name).trim();
}

/**
 * Merges the theme's text and line defaults under the author's option; the author's values win, except that nothing
 * animates while motion is off.
 */
export function buildOption(option: Plain, env: ChartEnv, host: Element): Plain {
  const ink = resolveVar(host, "--bang-color-ink");
  const lineStrong = resolveVar(host, "--bang-color-line-strong");
  const line = resolveVar(host, "--bang-color-line");
  const text = { fontSize: CHART_FONT_SIZE, color: ink };
  const merged: Plain = structuredClone(option);

  fillDefaults(merged, {
    animation: true,
    color: [ink, resolveVar(host, "--bang-color-signal-text"), resolveVar(host, "--bang-color-ink-muted"), lineStrong],
    textStyle: { fontFamily: resolveVar(host, "--bang-font-sans"), ...text },
  });
  for (const axis of [...asList(merged.xAxis), ...asList(merged.yAxis)]) {
    fillDefaults(axis, {
      axisLabel: text,
      nameTextStyle: text,
      axisLine: { lineStyle: { color: lineStrong } },
      axisTick: { lineStyle: { color: lineStrong } },
      splitLine: { lineStyle: { color: line } },
    });
  }
  for (const title of asList(merged.title)) {
    // ECharts turns these into a click handler that calls window.open without checking the protocol.
    for (const key of ["link", "sublink", "target", "subtarget"]) delete title[key];
    fillDefaults(title, { textStyle: text, subtextStyle: text });
  }
  for (const legend of asList(merged.legend)) fillDefaults(legend, { textStyle: text });
  for (const series of asList(merged.series)) {
    // The first bar series is filled with `ink`, so an `ink` label inside it would not show; ECharts picks a colour that does.
    const inside = series.type === "bar" && isInsideLabel(isPlain(series.label) ? series.label.position : undefined);
    fillDefaults(series, { label: inside ? { fontSize: CHART_FONT_SIZE } : text });
  }
  if (env.exportMode || env.reducedMotion) {
    // A series or an axis with its own `animation` ignores the top-level one.
    for (const part of [merged, ...asList(merged.series), ...asList(merged.xAxis), ...asList(merged.yAxis)]) part.animation = false;
  }
  return merged;
}

/**
 * The highlighted bar's fill, outline and label text colours. The fill is the theme's `signal-text`; where that is
 * close to `ink` in both lightness and hue (an accent frame), the bar is drawn hollow in `paper` with an `ink` outline. Elsewhere
 * the outline has the colour of the fill, so a bar only a few pixels long still shows that colour.
 */
export function chartHighlightColors(host: Element): {
  fill: string;
  border: string;
  insideLabel: string;
  outsideLabel: string;
} {
  const ink = resolveVar(host, "--bang-color-ink");
  const paper = resolveVar(host, "--bang-color-paper");
  const signal = resolveVar(host, "--bang-color-signal-text");
  const inkRgb = parseHex(ink);
  const paperRgb = parseHex(paper);
  const signalRgb = parseHex(signal);
  const hollow =
    inkRgb !== null && signalRgb !== null && contrastRatio(signalRgb, inkRgb) < 1.5 && chromaDistance(signalRgb, inkRgb) < 0.1;
  const fill = hollow ? paper : signal;
  const fillRgb = hollow ? paperRgb : signalRgb;
  let insideLabel = ink;
  if (fillRgb && inkRgb && paperRgb && contrastRatio(fillRgb, paperRgb) > contrastRatio(fillRgb, inkRgb)) insideLabel = paper;
  const border = hollow ? ink : signal;
  return { fill, border, insideLabel, outsideLabel: border };
}

const HIGHLIGHT_LABEL_SIZE = 44;

const HIDDEN_POINT = { itemStyle: { opacity: 0 }, label: { show: false }, labelLine: { show: false } };

function overlay(target: Plain, key: string, values: Plain): void {
  const current = target[key];
  target[key] = { ...(isPlain(current) ? current : {}), ...values };
}

const isInsideLabel = (position: unknown) =>
  position === undefined || (typeof position === "string" && position.startsWith("inside"));

/**
 * Turns the merged option of a single bar series into the point drawing: every value stays (so the axes, bar widths and
 * label places match the full chart), the bars not shown yet are transparent with no label, and the highlighted bar
 * gets the highlight fill, outline and label. `authored` is what the author set on the highlighted bar's label, read
 * before `buildOption` filled the defaults.
 */
export function applyChartPointView(merged: Plain, points: ChartPointRender, host: Element, authored: AuthoredLabel): void {
  const { source, view, stepped } = points;
  merged.animation = false;
  const series = asList(merged.series)[0];
  if (!series) return;
  Object.assign(series, { animation: false, large: false, progressive: 0, silent: true, selectedMode: false });
  if (stepped) series.showBackground = false;
  for (const legend of asList(merged.legend)) Object.assign(legend, { selectedMode: false, selector: false });

  const original = Array.isArray(series.data) ? series.data : [];
  const shown = new Set<number>();
  for (let i = 0; i < source.values.length && shown.size < view.visible; i++) {
    if (source.values[i] !== null) shown.add(i);
  }
  const colors = view.highlightIndex === null ? null : chartHighlightColors(host);
  const seriesLabel = isPlain(series.label) ? series.label : {};
  series.data = source.categories.map((_, i) => {
    const raw: unknown = i < original.length ? original[i] : null;
    const item: Plain = isPlain(raw) ? { ...raw } : { value: raw };
    delete item.selected;
    if (!shown.has(i)) {
      for (const [key, values] of Object.entries(HIDDEN_POINT)) overlay(item, key, values);
      for (const state of ["emphasis", "select", "blur"]) {
        const current = isPlain(item[state]) ? { ...item[state] } : {};
        for (const [key, values] of Object.entries(HIDDEN_POINT)) overlay(current, key, values);
        item[state] = current;
      }
    } else if (i === view.highlightIndex && colors) {
      overlay(item, "itemStyle", { color: colors.fill, opacity: 1, borderColor: colors.border, borderWidth: 6, borderType: "solid" });
      const itemLabel = isPlain(item.label) ? item.label : {};
      const position = itemLabel.position ?? seriesLabel.position;
      if (isInsideLabel(position)) {
        if (!authored.colors) overlay(item, "label", { color: colors.insideLabel, backgroundColor: colors.fill });
      } else {
        // A short bar has little room for colour, so the number beside it carries the highlight too.
        if (!authored.colors) overlay(item, "label", { color: colors.outsideLabel });
        if (!authored.font) overlay(item, "label", { fontSize: HIGHLIGHT_LABEL_SIZE, fontWeight: 700 });
      }
    }
    return item;
  });
}

/** What the author set on the label of the series or of the data item at `index`. */
export function authoredLabel(option: Plain, index: number | null): AuthoredLabel {
  const series = asList(option.series)[0];
  if (!series || index === null) return { colors: false, font: false };
  const item = Array.isArray(series.data) ? series.data[index] : undefined;
  const labels = [series.label, isPlain(item) ? item.label : undefined].filter(isPlain);
  const has = (...keys: string[]) => labels.some((label) => keys.some((key) => label[key] !== undefined));
  return { colors: has("color", "backgroundColor"), font: has("fontSize", "fontWeight") };
}

/** Creates an SVG chart in its own box inside `el`, waiting for the fonts the option's text needs before the first draw. */
export async function createChart(el: HTMLElement, text: string): Promise<ChartHandle> {
  await loadFonts(text, FONTS_TIMEOUT_MS);
  const box = document.createElement("div");
  box.style.width = "100%";
  box.style.height = "100%";
  el.append(box);
  const chart = echarts.init(box, null, { renderer: "svg" });
  return {
    render(option, env, points) {
      try {
        validateChartOption(option);
      } catch (error) {
        return Promise.reject(error);
      }
      const merged = buildOption(option, env, el);
      if (points) applyChartPointView(merged, points, el, authoredLabel(option, points.view.highlightIndex));
      return new Promise<void>((resolve) => {
        if (merged.animation === false) {
          chart.setOption(merged, true);
          resolve();
          return;
        }
        const done = () => {
          chart.off("finished", done);
          resolve();
        };
        chart.on("finished", done);
        chart.setOption(merged, true);
      });
    },
    resize: () => chart.resize(),
    dispose: () => {
      chart.dispose();
      box.remove();
    },
  };
}
