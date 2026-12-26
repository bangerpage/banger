import { afterEach, describe, expect, it, vi } from "vitest";
import { applyChartPointView, buildOption, authoredLabel, unsupportedOptionKey, validateChartOption } from "./chart-impl.js";

afterEach(() => vi.unstubAllGlobals());

const env = { exportMode: true, reducedMotion: false };

describe("chart-impl", () => {
  it("unsupportedOptionKey flags the keys that swap whole options", () => {
    for (const key of ["baseOption", "options", "media", "timeline"]) {
      expect(unsupportedOptionKey({ [key]: {}, series: [] })).toBe(key);
    }
    expect(unsupportedOptionKey({ series: [{ type: "bar" }] })).toBeNull();
  });

  it("buildOption drops title links from an object and from an array", () => {
    const link = { text: "a", link: "javascript:alert(1)", sublink: "javascript:alert(2)", target: "self", subtarget: "blank" };
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "#000" }));
    const host = {} as Element;
    const one = buildOption({ title: { ...link } }, env, host);
    expect(one.title).not.toHaveProperty("link");
    const many = buildOption({ title: [{ ...link }, { ...link }] }, env, host);
    for (const title of many.title as object[]) {
      for (const key of ["link", "sublink", "target", "subtarget"]) expect(title).not.toHaveProperty(key);
      expect(title).toHaveProperty("text", "a");
    }
  });

  it("buildOption leaves the colour of a label inside a bar to ECharts, and sets it everywhere else", () => {
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "#141414" }));
    const label = (series: Record<string, unknown>) =>
      (buildOption({ series: [series] }, env, {} as Element).series as { label: object }[])[0].label;
    expect(label({ type: "bar", label: { show: true } })).toEqual({ show: true, fontSize: 28 });
    expect(label({ type: "bar", label: { show: true, position: "insideTop" } })).not.toHaveProperty("color");
    expect(label({ type: "bar", label: { show: true, color: "#ABCDEF" } })).toHaveProperty("color", "#ABCDEF");
    expect(label({ type: "bar", label: { show: true, position: "top" } })).toHaveProperty("color", "#141414");
    expect(label({ type: "pie", label: { show: true } })).toHaveProperty("color", "#141414");
  });

  it("buildOption turns off every animation the author wrote while motion is off", () => {
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "#141414" }));
    const option = {
      animation: true,
      xAxis: { type: "category", animation: true },
      yAxis: [{ type: "value", animation: true }],
      series: [{ type: "bar", animation: true }, { type: "line" }],
    };
    const animations = (e: typeof env) => {
      const m = buildOption(option, e, {} as Element) as { animation: unknown; xAxis: typeof option.xAxis; yAxis: typeof option.yAxis; series: { animation?: boolean }[] };
      return [m.animation, m.xAxis.animation, m.yAxis[0].animation, ...m.series.map((s) => s.animation)];
    };
    expect(animations({ exportMode: true, reducedMotion: false })).toEqual([false, false, false, false, false]);
    expect(animations({ exportMode: false, reducedMotion: true })).toEqual([false, false, false, false, false]);
    expect(animations({ exportMode: false, reducedMotion: false })).toEqual([true, true, true, true, undefined]);
    expect(buildOption({}, { exportMode: false, reducedMotion: false }, {} as Element).animation).toBe(true);
    expect(buildOption({ animation: false }, { exportMode: false, reducedMotion: false }, {} as Element).animation).toBe(false);
  });

  it("validateChartOption keeps the type in the reason unless asked to leave it out", () => {
    expect(() => validateChartOption({ series: [{ type: "radar" }] })).toThrow("chart: unsupported series type: radar");
    expect(() => validateChartOption({ series: [{ type: "radar" }] }, true)).toThrow(/^chart: unsupported series type$/);
    expect(() => validateChartOption({ timeline: {} }, true)).toThrow('chart: unsupported option key "timeline"');
    expect(() => validateChartOption({ series: [{ type: "bar" }] })).not.toThrow();
  });

  describe("point view preserves geometry inputs and author styles", () => {
    const vars: Record<string, string> = {
      "--bang-color-ink": "#141414",
      "--bang-color-paper": "#F6F5F1",
      "--bang-color-signal-text": "#C2330E",
    };
    const host = {} as Element;
    const stub = (overrides: Record<string, string> = {}) =>
      vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: (name: string) => overrides[name] ?? vars[name] ?? "#000000" }));
    const source = { axis: "x" as const, categories: ["a", "b", "c", "d"], values: [72, null, 0, -4], count: 3 };
    const author = () => ({
      animation: true,
      title: { text: "t", link: "https://example.com" },
      legend: {},
      xAxis: { type: "category", data: source.categories },
      yAxis: { type: "value" },
      series: [
        {
          type: "bar",
          name: "A",
          showBackground: true,
          itemStyle: { borderRadius: 4 },
          label: { show: true, position: "top", formatter: "{c}h" } as Record<string, unknown>,
          data: [72, "-", { value: 0, selected: true, itemStyle: { color: "#123456" } }],
        },
      ],
    });
    const draw = (visible: number, highlightIndex: number | null, option = author(), stepped = true) => {
      const merged = buildOption(option, env, host);
      applyChartPointView(merged, { source, view: { visible, highlightIndex }, stepped }, host, authoredLabel(option, highlightIndex));
      const series = (merged.series as Record<string, unknown>[])[0];
      return { merged, series, data: series.data as Record<string, unknown>[] };
    };

    it("keeps every value, pads the missing tail and leaves the source option alone", () => {
      stub();
      const option = author();
      const before = structuredClone(option);
      const { merged, series, data } = draw(1, null, option);
      expect(option).toEqual(before);
      expect(data.map((d) => d.value)).toEqual([72, "-", 0, null]);
      expect(merged.animation).toBe(false);
      expect(series).toMatchObject({ animation: false, large: false, progressive: 0, silent: true, selectedMode: false, showBackground: false });
      expect(merged.legend).toMatchObject({ selectedMode: false, selector: false });
      expect(merged.title).not.toHaveProperty("link");
      expect(series.itemStyle).toEqual({ borderRadius: 4 });
      expect(series.label).toMatchObject({ show: true, position: "top", formatter: "{c}h" });
      expect(data[2]).not.toHaveProperty("selected");
    });

    it("hides the bars not shown yet in every state and keeps the shown ones as written", () => {
      stub();
      for (const visible of [0, 1, 2, 3]) {
        const { data } = draw(visible, null);
        const shown = [0, 2, 3].slice(0, visible);
        data.forEach((item, i) => {
          if (shown.includes(i)) {
            expect(item.label, `${visible}:${i}`).toBeUndefined();
            if (i === 2) expect(item.itemStyle).toEqual({ color: "#123456" });
            return;
          }
          expect(item.itemStyle, `${visible}:${i}`).toMatchObject({ opacity: 0 });
          expect(item.label).toEqual({ show: false });
          expect(item.labelLine).toEqual({ show: false });
          for (const state of ["emphasis", "select", "blur"]) {
            expect(item[state]).toEqual({ itemStyle: { opacity: 0 }, label: { show: false }, labelLine: { show: false } });
          }
        });
      }
    });

    it("draws the highlight over the author colour and leaves the other bars alone", () => {
      stub();
      const { data } = draw(3, 2);
      expect(data[2].itemStyle).toEqual({ color: "#C2330E", opacity: 1, borderColor: "#C2330E", borderWidth: 6, borderType: "solid" });
      expect(data[0].itemStyle).toBeUndefined();
      expect(data[0].label).toBeUndefined();
    });

    it("draws a hollow bar where signal-text is too close to ink", () => {
      stub({ "--bang-color-ink": "#FFFFFF", "--bang-color-paper": "#FF4A1C", "--bang-color-signal-text": "#FFF5F0" });
      const { data } = draw(3, 0);
      expect(data[0].itemStyle).toMatchObject({ color: "#FF4A1C", borderColor: "#FFFFFF" });
    });

    it("fills the bar where signal-text is as light as ink but another hue", () => {
      stub({ "--bang-color-ink": "#F2F5FA", "--bang-color-paper": "#0F1B2D", "--bang-color-signal-text": "#F6C945" });
      const { data } = draw(3, 0);
      expect(data[0].itemStyle).toMatchObject({ color: "#F6C945", borderColor: "#F6C945" });
    });

    it("gives an inside label of the highlight a background and the readable text colour unless the author set one", () => {
      stub();
      const inside = author();
      inside.series[0].label = { show: true, position: "insideTop", formatter: "{c}h" };
      const { data } = draw(3, 0, inside);
      expect(data[0].label).toEqual({ color: "#F6F5F1", backgroundColor: "#C2330E" });
      const omitted = author();
      omitted.series[0].label = { show: true };
      expect(draw(3, 0, omitted).data[0].label).toMatchObject({ backgroundColor: "#C2330E" });
      const colored = author();
      colored.series[0].label = { show: true, color: "#ABCDEF" };
      expect(draw(3, 0, colored).data[0].label).toBeUndefined();
    });

    it("enlarges and colours an outside label of the highlight, except for what the author styled", () => {
      stub();
      const label = (extra: Record<string, unknown>) => {
        const option = author();
        option.series[0].label = { show: true, position: "top", ...extra };
        return draw(3, 0, option).data[0].label;
      };
      expect(label({})).toEqual({ color: "#C2330E", fontSize: 44, fontWeight: 700 });
      expect(label({ color: "#ABCDEF" })).toEqual({ fontSize: 44, fontWeight: 700 });
      expect(label({ fontSize: 30 })).toEqual({ color: "#C2330E" });
      expect(label({ fontSize: 30, color: "#ABCDEF" })).toBeUndefined();
    });

    it("keeps the bar background for a highlight shown from the start", () => {
      stub();
      expect(draw(3, 0, author(), false).series.showBackground).toBe(true);
    });
  });
});
