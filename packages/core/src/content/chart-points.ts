type Plain = Record<string, unknown>;

/** Fixed messages for the point options; a message never carries the JSON, a category name or an attribute value. */
export const CHART_POINT_WARNINGS = {
  "invalid-step-unit": 'bang-chart: step-unit must be "point"; using the standard chart',
  "point-step-required": 'bang-chart: step-unit="point" needs step from 1 to 999; using the standard chart',
  "highlight-with-series-step": 'bang-chart: highlight-point needs step-unit="point" with step; ignoring highlight-point',
  "unsupported-point-option":
    "bang-chart: point options need one bar series with direct category and value axes; using the standard chart",
  "unsupported-point-data":
    "bang-chart: point options need category names and finite scalar bar values or missing values; using the standard chart",
  "too-many-point-steps": "bang-chart: point steps must end at step 999 or earlier; using the standard chart",
  "highlight-not-found": "bang-chart: highlight-point matches no category; ignoring highlight-point",
  "highlight-ambiguous": "bang-chart: highlight-point matches multiple categories; ignoring highlight-point",
  "highlight-missing-value": "bang-chart: highlight-point names a category with no value; ignoring highlight-point",
} as const;

export type ChartPointWarning = keyof typeof CHART_POINT_WARNINGS;

export interface ChartPointSource {
  /** The axis that holds the categories. */
  axis: "x" | "y";
  /** Category names as the author wrote them; numbers go through `String(number)`. */
  categories: readonly string[];
  /** One value per category; null where the value is missing (also past the end of a short `series.data`). */
  values: readonly (number | null)[];
  /** The number of bars that can be drawn: the values that are not missing. */
  count: number;
}

export type ChartPointMode =
  | { kind: "legacy"; warning: ChartPointWarning | null }
  | { kind: "steps"; source: ChartPointSource; start: number; highlightIndex: number | null; warning: ChartPointWarning | null }
  | { kind: "static"; source: ChartPointSource; highlightIndex: number; warning: null };

export type ChartPointRenderMode = Extract<ChartPointMode, { kind: "steps" | "static" }>;

export interface ChartPointView {
  /** How many of the drawable bars show, counted in category order and skipping missing values. */
  visible: number;
  /** The index into `categories` of the bar highlighted now, or null. */
  highlightIndex: number | null;
}

export interface ChartPointInput {
  stepPresent: boolean;
  firstStep: number | undefined;
  stepUnit: string | null;
  highlightPoint: string | null;
}

const MAX_STEP = 999;

const isPlain = (value: unknown): value is Plain => typeof value === "object" && value !== null && !Array.isArray(value);

/** A lone object, or the only object of a one-item array; undefined otherwise. */
function single(value: unknown): Plain | undefined {
  if (isPlain(value)) return value;
  if (Array.isArray(value) && value.length === 1 && isPlain(value[0])) return value[0];
  return undefined;
}

const zeroOrAbsent = (value: unknown) => value === undefined || value === 0;

type Shape = { axis: "x" | "y"; category: Plain; valueAxis: Plain; series: Plain } | null;

/** The option and series keys the point options cannot draw with every value in place. */
function optionShape(option: Plain, series: readonly unknown[]): Shape {
  if (series.length !== 1 || !isPlain(series[0]) || series[0].type !== "bar") return null;
  const bar = series[0];
  const x = single(option.xAxis);
  const y = single(option.yAxis);
  if (!x || !y) return null;
  if (option.grid !== undefined && !single(option.grid)) return null;
  if (option.dataset !== undefined || option.dataZoom !== undefined) return null;
  const isValueAxis = (axis: Plain) => axis.type === "value" || (axis.type === undefined && axis.data === undefined);
  let axis: "x" | "y";
  if (x.type === "category" && isValueAxis(y)) axis = "x";
  else if (y.type === "category" && isValueAxis(x)) axis = "y";
  else return null;
  const category = axis === "x" ? x : y;
  const valueAxis = axis === "x" ? y : x;
  for (const a of [x, y]) {
    if (!zeroOrAbsent(a.gridIndex) || a.gridId !== undefined) return null;
  }
  if (category.min !== undefined || category.max !== undefined) return null;
  if (valueAxis.breaks !== undefined || valueAxis.startValue !== undefined || valueAxis.scale === true) return null;
  if (bar.coordinateSystem !== undefined && bar.coordinateSystem !== "cartesian2d") return null;
  if (!zeroOrAbsent(bar.xAxisIndex) || !zeroOrAbsent(bar.yAxisIndex)) return null;
  if (bar.xAxisId !== undefined || bar.yAxisId !== undefined) return null;
  for (const key of ["encode", "dimensions", "datasetIndex", "datasetId", "labelLayout"]) {
    if (bar[key] !== undefined) return null;
  }
  if (bar.stack !== undefined && bar.stack !== "") return null;
  if (bar.realtimeSort === true) return null;
  if (bar.sampling !== undefined && bar.sampling !== "none") return null;
  const legends = option.legend === undefined ? [] : Array.isArray(option.legend) ? option.legend : [option.legend];
  for (const legend of legends) {
    if (isPlain(legend) && isPlain(legend.selected) && Object.values(legend.selected).includes(false)) return null;
  }
  return { axis, category, valueAxis, series: bar };
}

/** A scalar bar value: a finite number, or null for `null` and `"-"`; undefined when it is not one. */
function scalar(value: unknown): number | null | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (value === null || value === "-") return null;
  return undefined;
}

function readData(category: Plain, bar: Plain): { categories: string[]; values: (number | null)[] } | null {
  const names = category.data;
  if (!Array.isArray(names)) return null;
  const categories: string[] = [];
  for (const name of names) {
    if (typeof name === "string") categories.push(name);
    else if (typeof name === "number" && Number.isFinite(name)) categories.push(String(name));
    else return null;
  }
  const data = bar.data;
  if (!Array.isArray(data) || data.length > categories.length) return null;
  const values: (number | null)[] = [];
  for (const item of data) {
    const value = isPlain(item) ? ("value" in item ? scalar(item.value) : undefined) : scalar(item);
    if (value === undefined) return null;
    values.push(value);
  }
  while (values.length < categories.length) values.push(null);
  return { categories, values };
}

/** The value axis bound, resolved against the data; undefined when absent or not resolvable, false when not accepted. */
function bound(value: unknown, lowest: number | undefined, highest: number | undefined): number | undefined | false {
  if (value === undefined) return undefined;
  if (typeof value === "number") return Number.isFinite(value) ? value : false;
  if (value === "dataMin") return lowest;
  if (value === "dataMax") return highest;
  return false;
}

/** False when the value axis bounds would cut a bar off, flatten one to the base line or move the axis. */
function boundsKeepBars(valueAxis: Plain, values: readonly (number | null)[]): boolean {
  // A loop, not Math.min(...values): spreading a very large array overflows the call stack.
  let lowest: number | undefined;
  let highest: number | undefined;
  for (const v of values) {
    if (v === null) continue;
    if (lowest === undefined || v < lowest) lowest = v;
    if (highest === undefined || v > highest) highest = v;
  }
  const lo = bound(valueAxis.min, lowest, highest);
  const hi = bound(valueAxis.max, lowest, highest);
  if (lo === false || hi === false) return false;
  if (lo !== undefined && hi !== undefined && lo >= hi) return false;
  if (lowest === undefined || highest === undefined) return true;
  if (lo !== undefined && (lo > lowest || (lo > 0 && lo === lowest))) return false;
  if (hi !== undefined && (hi < highest || (hi < 0 && hi === highest))) return false;
  return true;
}

function matchHighlight(source: ChartPointSource, name: string): { index: number } | { warning: ChartPointWarning } {
  const hits: number[] = [];
  source.categories.forEach((c, i) => {
    if (c === name) hits.push(i);
  });
  if (hits.length === 0) return { warning: "highlight-not-found" };
  if (hits.length > 1) return { warning: "highlight-ambiguous" };
  if (source.values[hits[0]] === null) return { warning: "highlight-missing-value" };
  return { index: hits[0] };
}

/**
 * Which drawing the attributes and the option select: `legacy` draws series as before, `steps` reveals bars one step
 * each, `static` shows every bar with one highlighted. The checks run in order (attribute combination, shape, highlight)
 * and the first that fails decides the single warning.
 */
export function resolveChartPointMode(option: Plain, series: readonly unknown[], input: ChartPointInput): ChartPointMode {
  const { stepPresent, firstStep, stepUnit, highlightPoint } = input;
  if (stepUnit === null && highlightPoint === null) return { kind: "legacy", warning: null };
  if (stepUnit !== null && stepUnit !== "point") return { kind: "legacy", warning: "invalid-step-unit" };
  if (stepUnit === "point" && firstStep === undefined) return { kind: "legacy", warning: "point-step-required" };
  if (stepUnit === null && stepPresent) return { kind: "legacy", warning: "highlight-with-series-step" };

  const shape = optionShape(option, series);
  if (!shape) return { kind: "legacy", warning: "unsupported-point-option" };
  const data = readData(shape.category, shape.series);
  if (!data) return { kind: "legacy", warning: "unsupported-point-data" };
  if (!boundsKeepBars(shape.valueAxis, data.values)) return { kind: "legacy", warning: "unsupported-point-option" };
  const source: ChartPointSource = {
    axis: shape.axis,
    categories: data.categories,
    values: data.values,
    count: data.values.filter((v) => v !== null).length,
  };
  const match = highlightPoint === null ? null : matchHighlight(source, highlightPoint);

  if (stepUnit === null) {
    if (match === null || "warning" in match) return { kind: "legacy", warning: match?.warning ?? null };
    return { kind: "static", source, highlightIndex: match.index, warning: null };
  }
  const start = firstStep as number;
  const highlightIndex = match !== null && "index" in match ? match.index : null;
  const mode: ChartPointRenderMode = {
    kind: "steps",
    source,
    start,
    highlightIndex,
    warning: match !== null && "warning" in match ? match.warning : null,
  };
  if (chartPointStepCount(mode) > MAX_STEP) return { kind: "legacy", warning: "too-many-point-steps" };
  return mode;
}

/** The bars that show and the bar highlighted at `frameStep`. */
export function chartPointView(mode: ChartPointRenderMode, frameStep: number): ChartPointView {
  const n = mode.source.count;
  if (mode.kind === "static") return { visible: n, highlightIndex: mode.highlightIndex };
  const visible = Math.min(Math.max(frameStep - mode.start + 1, 0), n);
  const highlighted = mode.highlightIndex !== null && n > 0 && frameStep >= mode.start + n;
  return { visible, highlightIndex: highlighted ? mode.highlightIndex : null };
}

/** The `frameStep` at which the chart is complete: every bar, then the highlight when there is one. */
export function chartPointStepCount(mode: ChartPointRenderMode): number {
  if (mode.kind === "static") return 0;
  const n = mode.source.count;
  if (n === 0) return 0;
  return mode.start + n - 1 + (mode.highlightIndex !== null ? 1 : 0);
}
