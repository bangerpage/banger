import { describe, expect, it } from "vitest";
import {
  CHART_POINT_WARNINGS,
  chartPointStepCount,
  chartPointView,
  resolveChartPointMode,
  type ChartPointInput,
  type ChartPointMode,
  type ChartPointRenderMode,
} from "./chart-points.js";

type Plain = Record<string, unknown>;

const bars = (data: unknown[], categories: unknown[] = ["2022年", "2023年", "2024年", "2025年"], extra: Plain = {}): Plain => ({
  xAxis: { type: "category", data: categories },
  yAxis: { type: "value" },
  series: [{ type: "bar", data }],
  ...extra,
});

const seriesOf = (option: Plain): unknown[] =>
  option.series === undefined ? [] : Array.isArray(option.series) ? option.series : [option.series];

const stepped = (highlightPoint: string | null = null, firstStep = 1): ChartPointInput => ({
  stepPresent: true,
  firstStep,
  stepUnit: "point",
  highlightPoint,
});

const resolve = (option: Plain, input: ChartPointInput): ChartPointMode => resolveChartPointMode(option, seriesOf(option), input);

const asRender = (mode: ChartPointMode): ChartPointRenderMode => {
  if (mode.kind === "legacy") throw new Error(`expected a point mode, got legacy (${mode.warning})`);
  return mode;
};

describe("chart point attributes and data", () => {
  it("keeps the standard chart without the attributes", () => {
    expect(resolve(bars([1, 2, 3, 4]), { stepPresent: true, firstStep: 1, stepUnit: null, highlightPoint: null })).toEqual({
      kind: "legacy",
      warning: null,
    });
  });

  it.each([
    ["an unknown step-unit", { stepPresent: true, firstStep: 1, stepUnit: "bar", highlightPoint: "2025年" }, "invalid-step-unit"],
    ["step-unit without step", { stepPresent: false, firstStep: undefined, stepUnit: "point", highlightPoint: null }, "point-step-required"],
    ["step-unit with an invalid step", { stepPresent: true, firstStep: undefined, stepUnit: "point", highlightPoint: "2025年" }, "point-step-required"],
    ["highlight next to a series step", { stepPresent: true, firstStep: 1, stepUnit: null, highlightPoint: "2025年" }, "highlight-with-series-step"],
    ["highlight next to an invalid series step", { stepPresent: true, firstStep: undefined, stepUnit: null, highlightPoint: "2025年" }, "highlight-with-series-step"],
  ] as const)("falls back to the standard chart for %s", (_, input, warning) => {
    expect(resolve(bars([1, 2, 3, 4]), input)).toEqual({ kind: "legacy", warning });
  });

  it("matches the category name exactly and numbers by String(number)", () => {
    const names = ["2025", " 2025", "2025 ", "", "ｶ", "カ"];
    const option = bars([1, 2, 3, 4, 5, 6], names);
    expect(asRender(resolve(option, stepped("2025"))).highlightIndex).toBe(0);
    expect(asRender(resolve(option, stepped(""))).highlightIndex).toBe(3);
    expect(asRender(resolve(option, stepped("カ"))).highlightIndex).toBe(5);
    expect(resolve(option, stepped(" 2025 "))).toMatchObject({ kind: "steps", highlightIndex: null, warning: "highlight-not-found" });
    const numeric = bars([1, 2], [2025, 2026]);
    expect(asRender(resolve(numeric, stepped("2025"))).highlightIndex).toBe(0);
    for (const name of ["02025", "2025.0"]) {
      expect(resolve(numeric, stepped(name))).toMatchObject({ highlightIndex: null, warning: "highlight-not-found" });
    }
    expect(resolve(bars([1, 2], [2025, "2025"]), stepped("2025"))).toMatchObject({ highlightIndex: null, warning: "highlight-ambiguous" });
  });

  it("ignores the axis formatter and data item names", () => {
    const option = bars([{ value: 1, name: "x" }, 2], ["a", "b"]);
    (option.xAxis as Plain).axisLabel = { formatter: "{value} year" };
    expect(resolve(option, stepped("x"))).toMatchObject({ warning: "highlight-not-found" });
    expect(resolve(option, stepped("a year"))).toMatchObject({ warning: "highlight-not-found" });
    expect(asRender(resolve(option, stepped("a"))).highlightIndex).toBe(0);
  });

  it("treats a duplicated name as ambiguous even when one of them is missing", () => {
    expect(resolve(bars([1, null], ["a", "a"]), stepped("a"))).toMatchObject({ kind: "steps", warning: "highlight-ambiguous" });
  });

  it("drops only the highlight for a missing value while steps continue", () => {
    expect(resolve(bars([1, "-", 3, 4]), stepped("2023年"))).toMatchObject({
      kind: "steps",
      highlightIndex: null,
      warning: "highlight-missing-value",
    });
    expect(resolve(bars([1, 2]), stepped("2025年"))).toMatchObject({ warning: "highlight-missing-value" });
  });

  it("shows a highlight alone from the start, and falls back when it is not valid", () => {
    const input: ChartPointInput = { stepPresent: false, firstStep: undefined, stepUnit: null, highlightPoint: "2025年" };
    const mode = asRender(resolve(bars([72, 40, 18, 4]), input));
    expect(mode).toMatchObject({ kind: "static", highlightIndex: 3, warning: null });
    expect(chartPointStepCount(mode)).toBe(0);
    expect(chartPointView(mode, 0)).toEqual({ visible: 4, highlightIndex: 3 });
    expect(resolve(bars([72, 40, 18, 4]), { ...input, highlightPoint: "2026年" })).toEqual({ kind: "legacy", warning: "highlight-not-found" });
    expect(resolve(bars([72, 40, 18, null]), input)).toEqual({ kind: "legacy", warning: "highlight-missing-value" });
  });

  it.each([
    ["two series", { ...bars([1]), series: [{ type: "bar", data: [1] }, { type: "bar", data: [2] }] }],
    ["a line series", { ...bars([1]), series: [{ type: "line", data: [1] }] }],
    ["a pie series", { series: [{ type: "pie", data: [1] }] }],
    ["a scatter series", { ...bars([1]), series: [{ type: "scatter", data: [1] }] }],
    ["a dataset", bars([1], undefined, { dataset: { source: [] } })],
    ["dataZoom", bars([1], undefined, { dataZoom: [{}] })],
    ["two x axes", { ...bars([1]), xAxis: [{ type: "category", data: ["a"] }, { type: "category" }] }],
    ["two grids", bars([1], undefined, { grid: [{}, {}] })],
    ["two value axes", { ...bars([1]), xAxis: { type: "value" } }],
    ["a typed category value axis", { ...bars([1]), yAxis: { type: "log" } }],
    ["a category axis min", { ...bars([1]), xAxis: { type: "category", data: ["a"], min: 0 } }],
    ["a value axis startValue", { ...bars([1]), yAxis: { type: "value", startValue: 0 } }],
    ["value axis scale", { ...bars([1]), yAxis: { type: "value", scale: true } }],
    ["value axis breaks", { ...bars([1]), yAxis: { type: "value", breaks: [] } }],
    ["a legend that hides the series", bars([1], undefined, { legend: { selected: { A: false } } })],
  ])("falls back for %s", (_, option) => {
    expect(resolve(option as Plain, stepped())).toEqual({ kind: "legacy", warning: "unsupported-point-option" });
  });

  it.each([
    ["stack", { stack: "total" }],
    ["encode", { encode: { x: 0 } }],
    ["dimensions", { dimensions: ["a"] }],
    ["datasetIndex", { datasetIndex: 0 }],
    ["realtimeSort", { realtimeSort: true }],
    ["sampling", { sampling: "average" }],
    ["labelLayout", { labelLayout: { hideOverlap: true } }],
    ["a polar coordinate system", { coordinateSystem: "polar" }],
    ["another axis index", { yAxisIndex: 1 }],
    ["an axis id", { xAxisId: "x" }],
  ])("falls back for a series with %s", (_, extra) => {
    const option = bars([1, 2]);
    option.series = [{ type: "bar", data: [1, 2], ...extra }];
    expect(resolve(option, stepped())).toEqual({ kind: "legacy", warning: "unsupported-point-option" });
  });

  it("accepts the shapes it can draw", () => {
    const one = { xAxis: [{ type: "category", data: ["a"] }], yAxis: [{}], grid: {}, series: { type: "bar", data: [1], stack: "", sampling: "none" } };
    expect(resolve(one, stepped())).toMatchObject({ kind: "steps" });
    const horizontal = { xAxis: { type: "value" }, yAxis: { type: "category", data: ["a", "b"] }, series: [{ type: "bar", data: [1, 2] }] };
    expect(asRender(resolve(horizontal, stepped())).source.axis).toBe("y");
  });

  it.each([
    ["a numeric string", ["3"]],
    ["an array value", [[0, 3]]],
    ["an item without value", [{ name: "a" }]],
    ["an infinite value", [Infinity]],
    ["an object category name", null],
    ["too many values", [1, 2, 3, 4, 5]],
  ])("falls back for %s", (name, data) => {
    const option = data === null ? bars([1], [{ value: "a" }]) : bars(data);
    expect(resolve(option, stepped())).toEqual({ kind: "legacy", warning: "unsupported-point-data" });
    void name;
  });

  it("falls back when there are no category names", () => {
    const option = bars([1]);
    delete (option.xAxis as Plain).data;
    expect(resolve(option, stepped())).toEqual({ kind: "legacy", warning: "unsupported-point-data" });
  });

  it.each([
    ["a lower bound above the smallest value", { min: 10 }, [5, 20], false],
    ["an upper bound below the largest value", { max: 10 }, [5, 20], false],
    ["a lower bound at or above the upper bound", { min: 5, max: 5 }, [], false],
    ["a positive lower bound equal to the smallest value", { min: 5 }, [5, 20], false],
    ["dataMin with positive values", { min: "dataMin" }, [5, 20], false],
    ["a negative upper bound equal to the largest value", { max: -5 }, [-20, -5], false],
    ["dataMax with negative values", { max: "dataMax" }, [-20, -5], false],
    ["a bound that is not a number", { min: "auto" }, [5], false],
    ["bounds around the values", { min: 0, max: 100 }, [5, 20], true],
    ["dataMin at zero", { min: "dataMin" }, [0, 20], true],
    ["dataMax with positive values", { max: "dataMax" }, [5, 20], true],
    ["a negative lower bound equal to the smallest value", { min: -5 }, [-5, 20], true],
    ["bounds with every value missing", { min: 10, max: 20 }, [null, "-"], true],
  ])("checks the value axis bounds: %s", (_, axis, data, kept) => {
    const option = bars(data, ["a", "b"].slice(0, Math.max(data.length, 1)));
    option.yAxis = { type: "value", ...axis };
    const mode = resolve(option, stepped());
    if (kept) expect(mode.kind).toBe("steps");
    else expect(mode).toEqual({ kind: "legacy", warning: "unsupported-point-option" });
  });

  it("checks the shape before the highlight so one warning is given", () => {
    expect(resolve({ ...bars([1]), dataset: {} }, stepped("nothing"))).toEqual({ kind: "legacy", warning: "unsupported-point-option" });
  });

  it("falls back when the last step would pass 999", () => {
    expect(resolve(bars([1, 2]), stepped(null, 998))).toMatchObject({ kind: "steps" });
    expect(resolve(bars([1, 2]), stepped("2023年", 998))).toEqual({ kind: "legacy", warning: "too-many-point-steps" });
    expect(resolve(bars([1, 2, 3]), stepped(null, 998))).toEqual({ kind: "legacy", warning: "too-many-point-steps" });
  });

  it("gives a fixed message for every code", () => {
    for (const message of Object.values(CHART_POINT_WARNINGS)) expect(message).toMatch(/^bang-chart: /);
  });
});

describe("chart point step boundaries", () => {
  it("reveals four bars from step 1 and highlights on step 5", () => {
    const mode = asRender(resolve(bars([72, 40, 18, 4]), stepped("2025年")));
    expect(chartPointStepCount(mode)).toBe(5);
    expect([0, 1, 2, 3, 4, 5, 6].map((s) => chartPointView(mode, s))).toEqual([
      { visible: 0, highlightIndex: null },
      { visible: 1, highlightIndex: null },
      { visible: 2, highlightIndex: null },
      { visible: 3, highlightIndex: null },
      { visible: 4, highlightIndex: null },
      { visible: 4, highlightIndex: 3 },
      { visible: 4, highlightIndex: 3 },
    ]);
  });

  it("starts at S=2 and ends at S+N-1 without a highlight", () => {
    const mode = asRender(resolve(bars([1, 2, 3]), stepped(null, 2)));
    expect(chartPointStepCount(mode)).toBe(4);
    expect(chartPointView(mode, 1).visible).toBe(0);
    expect(chartPointView(mode, 2).visible).toBe(1);
    expect(chartPointView(mode, 4)).toEqual({ visible: 3, highlightIndex: null });
  });

  it("skips missing values, including a short data array", () => {
    const mode = asRender(resolve(bars([1, null, 3]), stepped("2024年")));
    expect(mode.source.values).toEqual([1, null, 3, null]);
    expect(mode.source.count).toBe(2);
    expect(chartPointStepCount(mode)).toBe(3);
    expect(chartPointView(mode, 2)).toEqual({ visible: 2, highlightIndex: null });
    expect(chartPointView(mode, 3)).toEqual({ visible: 2, highlightIndex: 2 });
  });

  it("counts 0 and negative values as bars", () => {
    const mode = asRender(resolve(bars([0, -3, 5, { value: 0 }]), stepped("2022年")));
    expect(mode.source.values).toEqual([0, -3, 5, 0]);
    expect(chartPointStepCount(mode)).toBe(5);
    expect(chartPointView(mode, 5).highlightIndex).toBe(0);
  });

  it("takes no steps when there is no bar", () => {
    for (const data of [[], [null, "-"]]) {
      const mode = asRender(resolve(bars(data), stepped()));
      expect(mode.source.count).toBe(0);
      expect(chartPointStepCount(mode)).toBe(0);
      expect(chartPointView(mode, 3)).toEqual({ visible: 0, highlightIndex: null });
    }
  });
});
