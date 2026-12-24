import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { webkit, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, openDeck, serveCore, type CoreServer, type Deck } from "./helpers.js";

let browser: Browser;
let server: CoreServer;
const opened: Deck[] = [];

beforeAll(async () => {
  server = await serveCore();
  browser = await launch();
});

afterAll(async () => {
  await Promise.all(opened.map((d) => d.context.close()));
  await browser.close();
  await server.close();
});

async function open(fixture: string, opts: Parameters<typeof openDeck>[3] = {}) {
  const deck = await openDeck(browser, server, fixture, opts);
  opened.push(deck);
  return deck;
}

const style = (page: Page, selector: string) =>
  page.evaluate((s) => {
    const cs = getComputedStyle(document.querySelector(s)!);
    return {
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      fontFamily: cs.fontFamily,
      color: cs.color,
      rowGap: cs.rowGap,
      alignItems: cs.alignItems,
    };
  }, selector);

describe("components", () => {
  it("wraps text, titles and lists with text-wrap: pretty", async () => {
    const { page } = await open("deck.html");
    const wraps = await page.evaluate(() => ["bang-title", "bang-text", "bang-list"].map((t) => getComputedStyle(document.querySelector(t)!).textWrap));
    expect(wraps).toEqual(["pretty", "pretty", "pretty"]);
  });

  it("draws 3xl and 4xl on a title and a stat value, and refuses them on running text", async () => {
    server.virtual.set(
      "display-sizes",
      `<!doctype html><html lang="ja"><head><meta charset="utf-8"><script type="module" src="/dist/index.js"></script></head><body>
<bang-root motion="none"><bang-frame id="a"><bang-title size="3xl">大きい</bang-title><bang-stat size="4xl" value="42"></bang-stat><bang-text size="3xl">本文</bang-text></bang-frame>
<bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root></body></html>`,
    );
    const { page } = await open("virtual/display-sizes.html");
    const seen = await page.evaluate(() => {
      const px = (el: Element) => getComputedStyle(el).fontSize;
      return [px(document.querySelector("bang-title")!), px(document.querySelector("bang-stat")!.shadowRoot!.querySelector(".value")!), px(document.querySelector("bang-text")!)];
    });
    expect(seen).toEqual(["216px", "324px", "36px"]);
  });

  it("adds no line to a centred text with <br> in WebKit", async () => {
    server.virtual.set(
      "webkit-wrap",
      `<!doctype html><html lang="ja"><head><meta charset="utf-8"><script type="module" src="/dist/index.js"></script></head><body>
<bang-root motion="none"><bang-frame id="a"><bang-stack align="center">
<bang-title size="2xl">それって<br>ドメイン駆動じゃん？</bang-title>
<bang-text size="l">それって<br>ドメイン駆動じゃん？</bang-text>
<bang-list size="l"><li>それって<br>ドメイン駆動じゃん？</li></bang-list>
</bang-stack></bang-frame><bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root></body></html>`,
    );
    const safari = await webkit.launch();
    try {
      const { page } = await openDeck(safari, server, "virtual/webkit-wrap.html");
      const lines = await page.evaluate(() =>
        ["bang-title", "bang-text", "bang-list li"].map((s) => {
          const range = document.createRange();
          range.selectNodeContents(document.querySelector(s)!);
          return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
        }),
      );
      expect(lines).toEqual([2, 2, 2]);
    } finally {
      await safari.close();
    }
  });

  it("sizes a stat caption with label-size and keeps xs by default", async () => {
    const { page } = await open("deck.html");
    const sizes = await page.evaluate(() => {
      const make = (attrs: string) => {
        const host = document.createElement("div");
        host.innerHTML = `<bang-stat value="1" label="caption" ${attrs}></bang-stat>`;
        document.querySelector("bang-frame")!.append(host);
        return host.firstElementChild as HTMLElement & { updateComplete: Promise<unknown> };
      };
      return Promise.all([make(""), make('label-size="m"')].map(async (el) => {
        await el.updateComplete;
        return getComputedStyle(el.shadowRoot!.querySelector(".label")!).fontSize;
      }));
    });
    expect(sizes).toEqual(["28px", "48px"]);
  });

  it("AC-CMP-2 title, text and stat use the presentation scale and tones", async () => {
    const { page } = await open("deck.html", { query: "mode=export" });
    const title = await style(page, "bang-title");
    expect(title.fontSize).toBe("96px");
    expect(title.fontWeight).toBe("800");
    expect(title.fontFamily).toContain("Bricolage Grotesque");
    const text = await style(page, "bang-text");
    expect(text.fontSize).toBe("36px");
    expect(text.fontFamily).toContain("Noto Sans JP");
    expect((await style(page, "#accent")).color).toBe("rgb(194, 51, 14)");
    const stat = await page.evaluate(() => document.querySelector("#stat")!.shadowRoot!.textContent);
    expect(stat).toContain("1,200");
    expect(stat).toContain("members");
  });

  it("AC-CMP-3 list reveals items from its step", async () => {
    const { page } = await open("deck.html", { query: "mode=export" });
    const items = (selector: string) =>
      page.evaluate((s) => [...document.querySelectorAll(`${s} > li`)].map((li) => li.hasAttribute("data-bang-later")), selector);
    const go = (stop: number, step: number) =>
      page.evaluate(async ([a, b]) => (document.querySelector("bang-root") as any).goto(a, b), [stop, step]);
    await go(1, 0);
    expect(await items("#stepped")).toEqual([true, true]);
    await go(1, 1);
    await page.waitForTimeout(50);
    expect(await items("#stepped")).toEqual([false, true]);
    await go(1, 2);
    await page.waitForTimeout(50);
    expect(await items("#stepped")).toEqual([false, false]);
    expect(await items("#plain")).toEqual([false, false]);
  });

  it("AC-CMP-4 columns split by ratio and stack applies gap and align", async () => {
    const { page, warnings } = await open("deck.html", { query: "mode=export" });
    const widths = (selector: string) =>
      page.evaluate((s) => [...document.querySelector(s)!.children].map((c) => (c as HTMLElement).offsetWidth), selector);
    const [left, right] = await widths("#cols");
    expect(Math.abs(right - left * 2)).toBeLessThanOrEqual(2);
    const [x, y] = await widths("#badcols");
    expect(Math.abs(x - y)).toBeLessThanOrEqual(1);
    expect(warnings.some((w) => w.includes('ratio="1:2:3"'))).toBe(true);
    expect((await style(page, "#cols")).alignItems).toBe("center");
    expect(await page.evaluate(() => getComputedStyle(document.querySelector("#cols > bang-text")!).textAlign)).toBe("start");
    expect((await style(page, "#badcols")).alignItems).toBe("stretch");
    const stack = await style(page, "#stack");
    expect(stack.rowGap).toBe("48px");
    expect(stack.alignItems).toBe("center");
  });

  it("AC-CMP-10 image resolves ready when loaded and fails when the file is missing", async () => {
    const { page } = await open("deck.html", { query: "mode=export" });
    const report = await page.evaluate(() => (document.querySelector("bang-root") as any).ready({ fontsTimeoutMs: 15000 }));
    expect(report.failed).toEqual([]);
    server.virtual.set(
      "missing-image",
      `<script type="module" src="/dist/index.js"></script><bang-root><bang-frame id="a"><bang-image src="missing.png"></bang-image></bang-frame></bang-root>`,
    );
    const broken = await open("virtual/missing-image.html", { query: "mode=export" });
    const brokenReport = await broken.page.evaluate(() =>
      (document.querySelector("bang-root") as any).ready({ fontsTimeoutMs: 15000 }),
    );
    expect(brokenReport.ok).toBe(false);
    expect(brokenReport.failed[0].reason).toContain("image failed to load");
  });

  describe("chart", () => {
    const go = (page: Page, stop: number, step: number) =>
      page.evaluate(async ([a, b]) => (document.querySelector("bang-root") as any).goto(a, b), [stop, step]);
    const chartState = (page: Page, selector: string) =>
      page.evaluate(async (s) => {
        const el = document.querySelector(s) as any;
        await el.renderReady;
        return {
          svgs: el.shadowRoot.querySelectorAll("svg").length,
          canvases: el.shadowRoot.querySelectorAll("canvas").length,
          visible: el.visibleSeries as number,
          animation: el.animationEnabled as boolean,
        };
      }, selector);
    const ready = (page: Page) =>
      page.evaluate(
        () => (document.querySelector("bang-root") as any).ready() as Promise<{ failed: { tag: string; selector: string; reason: string }[]; warnings: string[] }>,
      );
    /** What the point drawing shows: every SVG path and text with its colors and box, and the accessible summary. */
    const pointChartState = (page: Page, selector: string) =>
      page.evaluate(async (s) => {
        const el = document.querySelector(s) as any;
        await el.renderReady;
        const root = el.shadowRoot as ShadowRoot;
        const box = (e: Element) => {
          const r = e.getBoundingClientRect();
          return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10);
        };
        const seen = (cs: CSSStyleDeclaration) => cs.opacity !== "0" && cs.fillOpacity !== "0" && cs.display !== "none";
        const paths = [...root.querySelectorAll("svg path")].map((p) => {
          const cs = getComputedStyle(p);
          return { fill: cs.fill, stroke: cs.stroke, width: parseFloat(cs.strokeWidth), shown: seen(cs), box: box(p) };
        });
        const texts = [...root.querySelectorAll("svg text")].map((t) => {
          const cs = getComputedStyle(t);
          return { text: t.textContent ?? "", fill: cs.fill, shown: seen(cs), box: box(t) };
        });
        const summary = root.querySelector(".chart-summary") as HTMLElement;
        return {
          svgs: root.querySelectorAll("svg").length,
          size: [...root.querySelectorAll("svg")].map((v) => [v.getAttribute("width"), v.getAttribute("height")]),
          visible: el.visibleSeries as number,
          stepCount: el.stepCount as number,
          animation: el.animationEnabled as boolean,
          chartHidden: root.querySelector(".chart")!.getAttribute("aria-hidden"),
          summary: {
            hidden: summary.hidden,
            role: summary.getAttribute("role"),
            label: summary.getAttribute("aria-label"),
            description: summary.getAttribute("aria-description"),
          },
          paths,
          texts,
        };
      }, selector);
    type PointState = Awaited<ReturnType<typeof pointChartState>>;
    const outlined = (state: PointState) => state.paths.filter((p) => p.width === 6);
    /** The box a 6px outline drawn inside the bar covers: the path is inset by half the stroke. */
    const outer = (b: number[]) => [b[0] - 3, b[1] - 3, b[2] + 6, b[3] + 6];
    const near = (a: number[] | undefined, b: number[]) => a !== undefined && a.every((v, i) => Math.abs(v - b[i]) <= 0.5);
    const shownLabels = (state: PointState, suffix: string) =>
      state.texts
        .filter((t) => t.shown && t.text.endsWith(suffix))
        .map((t) => ({ text: t.text, box: t.box }))
        .sort((a, b) => (a.text < b.text ? -1 : 1));
    const axisTexts = (state: PointState, suffix: string) => state.texts.filter((t) => !t.text.endsWith(suffix)).map((t) => ({ text: t.text, box: t.box }));
    const chartHtml = () => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../fixtures/chart.html"), "utf8");

    it("AC-CMP-5 draws an svg, reveals series by step and disables animation when exporting or reduced", async () => {
      const live = await open("chart.html");
      await go(live.page, 0, 0);
      const first = await chartState(live.page, "#bars");
      expect(first).toMatchObject({ svgs: 1, canvases: 0, visible: 0, animation: true });
      for (const step of [1, 2, 3]) {
        await go(live.page, 0, step);
        expect((await chartState(live.page, "#bars")).visible).toBe(step);
      }
      const exported = await open("chart.html", { query: "mode=export" });
      expect((await chartState(exported.page, "#bars")).animation).toBe(false);
      const reduced = await open("chart.html", { reducedMotion: "reduce" });
      expect((await chartState(reduced.page, "#bars")).animation).toBe(false);
    });

    it("AC-CMP-5 a chart detached and re-attached draws again", async () => {
      const { page } = await open("chart.html");
      await go(page, 0, 2);
      await chartState(page, "#bars");
      const state = await page.evaluate(async () => {
        const el = document.querySelector("#bars") as any;
        const parent = el.parentElement as HTMLElement;
        const next = el.nextSibling;
        el.remove();
        parent.insertBefore(el, next);
        await el.updateComplete;
        await el.renderReady;
        return { svgs: el.shadowRoot.querySelectorAll("svg").length, visible: el.visibleSeries as number };
      });
      expect(state).toEqual({ svgs: 1, visible: 2 });
    });

    it("the standalone runtime draws a chart without fetching any other runtime file", async () => {
      const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../fixtures/chart.html"), "utf8");
      server.virtual.set("chart-standalone", html.replace("/dist/index.js", "/dist/standalone.js"));
      const requested: string[] = [];
      const { page } = await open("virtual/chart-standalone.html", {
        routes: (p) =>
          p.route("**/dist/**", (route) => {
            const path = new URL(route.request().url()).pathname;
            requested.push(path);
            return path === "/dist/standalone.js" ? route.continue() : route.abort();
          }),
      });
      await go(page, 0, 2);
      expect(await chartState(page, "#bars")).toMatchObject({ svgs: 1, visible: 2 });
      await go(page, 4, 5);
      const points = await pointChartState(page, "#points");
      expect(points.paths.filter((p) => p.width === 6)).toHaveLength(1);
      expect(points.summary.description).toBe("A: 5, B: 0, D: -3, E: 8 (highlighted)");
      expect((await pointChartState(page, "#points-static")).paths.filter((p) => p.width === 6)).toHaveLength(1);
      expect(requested).toEqual(["/dist/standalone.js"]);
    });

    it("point steps follow the stop and preserve bar geometry", async () => {
      const { page } = await open("chart.html", { query: "mode=export" });
      const path = await page.evaluate(() => (document.querySelector("bang-root") as any).getPath() as { steps: number }[]);
      expect(path.slice(4, 7).map((s) => s.steps)).toEqual([5, 5, 0]);

      const colors = ["rgb(17, 0, 1)", "rgb(17, 0, 2)", "rgb(17, 0, 4)", "rgb(17, 0, 5)"];
      await go(page, 4, 4);
      const full = await pointChartState(page, "#points");
      const fullBars = colors.map((c) => full.paths.find((p) => p.fill === c)!.box);
      const descriptions = ["No bars are visible.", "A: 5", "A: 5, B: 0", "A: 5, B: 0, D: -3", "A: 5, B: 0, D: -3, E: 8"];
      const labels = ["5 h", "0 h", "-3 h", "8 h"];
      for (let step = 0; step <= 4; step++) {
        await go(page, 4, step);
        const state = await pointChartState(page, "#points");
        expect(state).toMatchObject({ svgs: 1, visible: 1, stepCount: 5, animation: false, chartHidden: "true" });
        expect(axisTexts(state, " h"), `step ${step}`).toEqual(axisTexts(full, " h"));
        colors.forEach((c, i) => {
          const bar = state.paths.find((p) => p.fill === c);
          expect(bar?.box, `step ${step} ${c}`).toEqual(fullBars[i]);
          expect(bar?.shown, `step ${step} ${c}`).toBe(i < step);
        });
        const shown = shownLabels(state, " h");
        expect(shown.map((l) => l.text).sort()).toEqual(labels.slice(0, step).sort());
        for (const label of shown) expect(label).toEqual(shownLabels(full, " h").find((l) => l.text === label.text));
        expect(outlined(state)).toEqual([]);
        expect(state.summary).toEqual({ hidden: false, role: "img", label: "Bar chart", description: descriptions[step] });
      }

      await go(page, 4, 5);
      const last = await pointChartState(page, "#points");
      expect(outlined(last)).toHaveLength(1);
      expect(near(outer(outlined(last)[0].box), fullBars[3])).toBe(true);
      expect(last.paths.some((p) => p.fill === colors[3])).toBe(false);
      expect(axisTexts(last, " h")).toEqual(axisTexts(full, " h"));
      const others = (state: PointState) => shownLabels(state, " h").filter((l) => l.text !== "8 h");
      expect(others(last)).toEqual(others(full));
      const height = (state: PointState) => shownLabels(state, " h").find((l) => l.text === "8 h")!.box[3];
      expect(height(last)).toBeGreaterThan(height(full) * 1.4);
      expect(last.summary.description).toBe("A: 5, B: 0, D: -3, E: 8 (highlighted)");

      await go(page, 4, 4);
      const back = await pointChartState(page, "#points");
      expect(outlined(back)).toEqual([]);
      expect(back.paths.find((p) => p.fill === colors[3])?.box).toEqual(fullBars[3]);

      const horizontal = ["rgb(34, 0, 1)", "rgb(34, 0, 2)", "rgb(34, 0, 3)"];
      await go(page, 5, 4);
      const hFull = await pointChartState(page, "#points-horizontal");
      const hBars = horizontal.map((c) => hFull.paths.find((p) => p.fill === c)!.box);
      for (const [step, count] of [[0, 0], [1, 0], [2, 1], [3, 2], [4, 3]]) {
        await go(page, 5, step);
        const state = await pointChartState(page, "#points-horizontal");
        expect(axisTexts(state, " min"), `step ${step}`).toEqual(axisTexts(hFull, " min"));
        horizontal.forEach((c, i) => {
          const bar = state.paths.find((p) => p.fill === c);
          expect(bar?.box, `step ${step} ${c}`).toEqual(hBars[i]);
          expect(bar?.shown, `step ${step} ${c}`).toBe(i < count);
        });
        expect(outlined(state)).toEqual([]);
      }
      await go(page, 5, 5);
      const hLast = await pointChartState(page, "#points-horizontal");
      const zero = outlined(hLast);
      expect(zero).toHaveLength(1);
      // A 0 bar has no width: its outline is a thick line across the bar's height.
      expect(zero[0].box[2]).toBe(0);
      expect(near([zero[0].box[1], zero[0].box[3]], [hBars[1][1], hBars[1][3]])).toBe(true);
      expect(hLast.summary.description).toBe("One: 12, Zero: 0 (highlighted), Three: 7");
      expect(axisTexts(hLast, " min")).toEqual(axisTexts(hFull, " min"));
    });

    it("point bars not shown yet stay hidden on hover and click, and the legend does not toggle", async () => {
      const { page } = await open("chart.html", { reducedMotion: "reduce" });
      await go(page, 4, 4);
      const full = await pointChartState(page, "#points");
      const hiddenBox = full.paths.find((p) => p.fill === "rgb(17, 0, 5)")!.box;
      const legend = full.texts.find((t) => t.text === "Hours")!.box;
      await go(page, 4, 1);
      await page.mouse.move(hiddenBox[0] + hiddenBox[2] / 2, hiddenBox[1] + hiddenBox[3] / 2);
      await page.mouse.down();
      await page.mouse.up();
      await page.mouse.click(legend[0] + legend[2] / 2, legend[1] + legend[3] / 2);
      await page.waitForTimeout(100);
      const state = await pointChartState(page, "#points");
      expect(state.paths.find((p) => p.fill === "rgb(17, 0, 5)")?.shown).toBe(false);
      expect(state.paths.find((p) => p.fill === "rgb(17, 0, 1)")?.shown).toBe(true);
      expect(shownLabels(state, " h").map((l) => l.text)).toEqual(["5 h"]);
      expect(state.summary.description).toBe("A: 5");
    });

    it("point steps stop where an explicit steps ends and a later stop of the frame highlights", async () => {
      const html = chartHtml();
      server.virtual.set("chart-short", html.replace('<bang-stop frame="point-vertical">', '<bang-stop frame="point-vertical" steps="4">'));
      const short = await open("virtual/chart-short.html", { query: "mode=export" });
      await go(short.page, 4, 4);
      expect(outlined(await pointChartState(short.page, "#points"))).toEqual([]);
      expect((await ready(short.page)).warnings).toContain('frame "point-vertical" needs 5 steps but its stops provide at most 4');

      server.virtual.set(
        "chart-later",
        html.replace(
          '<bang-stop frame="point-vertical">',
          '<bang-stop frame="point-vertical" steps="4"></bang-stop><bang-stop frame="point-vertical" steps="5">',
        ),
      );
      const later = await open("virtual/chart-later.html", { query: "mode=export" });
      await go(later.page, 4, 4);
      expect(outlined(await pointChartState(later.page, "#points"))).toEqual([]);
      await go(later.page, 5, 0);
      const carried = await pointChartState(later.page, "#points");
      expect(outlined(carried)).toEqual([]);
      expect(carried.summary.description).toBe("A: 5, B: 0, D: -3, E: 8");
      await go(later.page, 5, 5);
      expect(outlined(await pointChartState(later.page, "#points"))).toHaveLength(1);
      expect((await ready(later.page)).warnings.filter((w) => w.includes("needs"))).toEqual([]);
      await go(later.page, 4, 4);
      expect(outlined(await pointChartState(later.page, "#points"))).toEqual([]);
    });

    it("point warnings preserve standard charts", async () => {
      const bars = (attrs: string, id: string, option: string) =>
        `<bang-chart id="${id}" ${attrs}><script type="application/json">${option}</script></bang-chart>`;
      const axes = `"xAxis": { "type": "category", "data": ["a", "b", "c"] }, "yAxis": { "type": "value" }`;
      const one = `{ ${axes}, "series": [{ "type": "bar", "data": [1, 2, 3] }] }`;
      const charts = [
        bars('step="1" step-unit="bars"', "w-unit", one),
        bars('step-unit="point"', "w-required", one),
        bars('step="1" highlight-point="a"', "w-series", one),
        bars('step="1" step-unit="point"', "w-line", `{ ${axes}, "series": [{ "type": "line", "data": [1, 2, 3] }] }`),
        bars('highlight-point="a"', "w-pie", `{ "series": [{ "type": "pie", "data": [{ "name": "a", "value": 1 }] }] }`),
        bars('step="1" step-unit="point"', "w-scatter", `{ ${axes}, "series": [{ "type": "scatter", "data": [1, 2, 3] }] }`),
        bars('step="1" step-unit="point"', "w-dataset", `{ "dataset": { "source": [["a", 1]] }, "xAxis": { "type": "category" }, "yAxis": {}, "series": [{ "type": "bar" }] }`),
        bars('highlight-point="c"', "w-bound", `{ "xAxis": { "type": "category", "data": ["a", "b", "c"] }, "yAxis": { "type": "value", "max": 5 }, "series": [{ "type": "bar", "data": [1, 2, 9] }] }`),
        bars('step="1" step-unit="point" highlight-point="z"', "w-none", one),
        bars('step="1" step-unit="point"', "w-radar", `{ "radar": { "indicator": [{ "name": "a", "max": 5 }] }, "series": [{ "type": "radar", "data": [{ "value": [3] }] }] }`),
      ];
      const multi = bars(
        'step="1" step-unit="point"',
        "w-multi",
        `{ ${axes}, "series": [{ "type": "bar", "data": [1, 2, 3] }, { "type": "bar", "data": [2, 3, 4] }, { "type": "bar", "data": [3, 4, 5] }] }`,
      );
      server.virtual.set(
        "chart-warnings",
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><script type="module" src="/dist/index.js"></script></head><body>
<bang-root><bang-frame id="w">${charts.join("\n")}</bang-frame><bang-frame id="m" at="1,0">${multi}</bang-frame>
<bang-path><bang-stop frame="w"></bang-stop><bang-stop frame="m"></bang-stop></bang-path></bang-root></body></html>`,
      );
      const expected = [
        'bang-chart#w-unit: bang-chart: step-unit must be "point"; using the standard chart',
        'bang-chart#w-required: bang-chart: step-unit="point" needs step from 1 to 999; using the standard chart',
        'bang-chart#w-series: bang-chart: highlight-point needs step-unit="point" with step; ignoring highlight-point',
        ...["w-line", "w-pie", "w-scatter", "w-dataset", "w-bound", "w-multi"].map(
          (id) => `bang-chart#${id}: bang-chart: point options need one bar series with direct category and value axes; using the standard chart`,
        ),
        "bang-chart#w-none: bang-chart: highlight-point matches no category; ignoring highlight-point",
      ].sort();
      const pointWarnings = (warnings: string[]) => warnings.filter((w) => w.includes(": bang-chart: ")).sort();

      const first = await open("virtual/chart-warnings.html", { query: "mode=export" });
      await go(first.page, 0, 0);
      const report = await ready(first.page);
      expect(pointWarnings(report.warnings)).toEqual(expected);
      expect(report.failed).toEqual([{ selector: "bang-chart#w-radar", tag: "bang-chart", reason: "chart: unsupported series type" }]);
      expect(pointWarnings(first.warnings.map((w) => w.replace(/^\[banger\] /, "")))).toEqual(expected);
      for (const id of ["#w-unit", "#w-required", "#w-series", "#w-line", "#w-bound"]) {
        expect((await pointChartState(first.page, id)).summary.hidden, id).toBe(true);
      }
      const path = await first.page.evaluate(() => (document.querySelector("bang-root") as any).getPath() as { steps: number }[]);
      expect(path.map((s) => s.steps)).toEqual([3, 3]);
      for (const step of [0, 1, 2]) {
        await go(first.page, 1, step);
        expect((await chartState(first.page, "#w-multi")).visible, `step ${step}`).toBe(step);
      }
      await go(first.page, 0, 1);
      expect((await chartState(first.page, "#w-unit")).visible).toBe(1);
      expect((await pointChartState(first.page, "#w-none")).summary.description).toBe("a: 1");

      const direct = await open("virtual/chart-warnings.html", { query: "mode=export" });
      await go(direct.page, 0, 3);
      expect(pointWarnings((await ready(direct.page)).warnings)).toEqual(expected);
      expect(outlined(await pointChartState(direct.page, "#w-none"))).toEqual([]);
    });

    it("point charts settle on the latest render across modes", async () => {
      let releaseChunk!: () => void;
      const chunk = new Promise<void>((resolve) => (releaseChunk = resolve));
      let releaseFonts!: () => void;
      const fonts = new Promise<void>((resolve) => (releaseFonts = resolve));
      const { page, errors } = await open("chart.html", {
        query: "mode=export",
        routes: async (p) => {
          await p.route("**/dist/chunks/chart-impl-*", async (route) => {
            await chunk;
            await route.continue();
          });
          await p.route("https://fonts.googleapis.com/**", async (route) => {
            await fonts;
            await route.fulfill({ status: 200, contentType: "text/css", body: "" });
          });
        },
      });
      const shuffle = (a: number, b: number) =>
        page.evaluate(async ([x, y]) => {
          const root = document.querySelector("bang-root") as any;
          void root.goto(4, 1);
          void root.goto(4, 5);
          const el = document.querySelector("#points")!;
          const parent = el.parentElement!;
          const next = el.nextSibling;
          el.remove();
          parent.insertBefore(el, next);
          void root.goto(4, x);
          await root.goto(4, y);
        }, [a, b]);
      await shuffle(3, 5);
      releaseChunk();
      await shuffle(0, 2);
      releaseFonts();
      await page.evaluate(() => (document.querySelector("bang-root") as any).ready());
      const state = await pointChartState(page, "#points");
      expect(state.svgs).toBe(1);
      expect(state.paths.filter((p) => p.fill.startsWith("rgb(17, 0,") && p.shown).map((p) => p.fill)).toEqual(["rgb(17, 0, 1)", "rgb(17, 0, 2)"]);
      expect(outlined(state)).toEqual([]);
      expect(state.summary.description).toBe("A: 5, B: 0");
      expect(errors).toEqual([]);

      await page.evaluate(() => {
        const el = document.querySelector("#points") as HTMLElement;
        el.style.flex = "none";
        el.style.height = "600px";
      });
      await page.waitForFunction(() => (document.querySelector("#points") as any).shadowRoot.querySelector("svg")?.getAttribute("height") === "600", undefined, {
        polling: 20,
      });
      await go(page, 4, 5);
      const resized = await pointChartState(page, "#points");
      expect(resized.svgs).toBe(1);
      expect(outlined(resized)).toHaveLength(1);
      expect(resized.summary.description).toBe("A: 5, B: 0, D: -3, E: 8 (highlighted)");

      const animated = chartHtml().replace('"name": "Hours",', '"name": "Hours", "animation": true, "animationDuration": 5000,');
      server.virtual.set(
        "chart-animated",
        animated.replace('"xAxis": { "type": "category", "data": ["A", "B", "C", "D", "E"] },', '"animation": true, "xAxis": { "type": "category", "data": ["A", "B", "C", "D", "E"] },'),
      );
      const boxes: number[][][] = [];
      for (const opts of [{}, { reducedMotion: "reduce" as const }, { query: "mode=export" }]) {
        const deck = await open("virtual/chart-animated.html", opts);
        await go(deck.page, 4, 5);
        const drawn = await pointChartState(deck.page, "#points");
        expect(drawn.animation).toBe(false);
        expect(outlined(drawn)).toHaveLength(1);
        boxes.push(drawn.paths.filter((p) => p.fill.startsWith("rgb(17, 0,") || p.width === 6).map((p) => p.box));
      }
      expect(boxes[0]).toEqual(boxes[2]);
      expect(boxes[1]).toEqual(boxes[2]);
    });

    it("point warnings follow the language shown", async () => {
      const option = `{ "xAxis": { "type": "category", "data": ["x", "y"] }, "yAxis": { "type": "value" }, "series": [{ "type": "bar", "data": [1, 2] }] }`;
      server.virtual.set(
        "chart-languages",
        `<!doctype html><html lang="ja"><head><meta charset="utf-8"><script type="module" src="/dist/index.js"></script></head><body>
<bang-root languages="ja en" motion="none"><bang-frame id="a">
<bang-chart id="ja-chart" lang="ja" step="1" step-unit="point" highlight-point="無い"><script type="application/json">${option}</script></bang-chart>
<bang-chart id="en-chart" lang="en" highlight-point="y"><script type="application/json">${option}</script></bang-chart>
</bang-frame><bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root></body></html>`,
      );
      const { page } = await open("virtual/chart-languages.html", { query: "lang=ja" });
      const message = "bang-chart#ja-chart: bang-chart: highlight-point matches no category; ignoring highlight-point";
      const pressL = async () => {
        await page.keyboard.press("l");
        await page.waitForTimeout(150);
      };
      expect((await ready(page)).warnings).toContain(message);
      expect((await pointChartState(page, "#ja-chart")).summary).toMatchObject({ label: "棒グラフ", description: "表示中の棒はありません" });
      await pressL();
      expect(await page.evaluate(() => (document.querySelector("bang-root") as any).getLanguage())).toBe("en");
      expect((await ready(page)).warnings).not.toContain(message);
      expect((await pointChartState(page, "#en-chart")).summary).toMatchObject({ label: "Bar chart", description: "x: 1, y: 2 (highlighted)" });
      await pressL();
      expect((await ready(page)).warnings).toContain(message);
      await go(page, 0, 2);
      expect((await pointChartState(page, "#ja-chart")).summary.description).toBe("x: 1、y: 2");
    });

    const rgb = (value: string): [number, number, number] => {
      const hex = /^#([0-9a-f]{6})$/i.exec(value.trim());
      if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) as [number, number, number];
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(value);
      if (!m) throw new Error(`not a color: ${value}`);
      return [Number(m[1]), Number(m[2]), Number(m[3])];
    };
    const contrast = (a: string, b: string) => {
      const lum = (c: [number, number, number]) =>
        c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const [x, y] = [lum(rgb(a)), lum(rgb(b))];
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const same = (a: string, b: string) => a !== "none" && b !== "none" && rgb(a).join() === rgb(b).join();

    for (const theme of ["light", "dark"]) {
      it(`point highlights remain readable and accessible (${theme})`, async () => {
        const cats = `["zero", "short", "tall"]`;
        const vertical = (label: string) =>
          `{ "xAxis": { "type": "category", "data": ${cats} }, "yAxis": { "type": "value" }, "series": [{ "type": "bar", "data": [0, 1, 50], "label": ${label} }] }`;
        const horizontal = (label: string) =>
          `{ "yAxis": { "type": "category", "data": ${cats} }, "xAxis": { "type": "value" }, "series": [{ "type": "bar", "data": [0, 1, 50], "label": ${label} }] }`;
        const inside = `{ "show": true, "formatter": "{c} u" }`;
        const top = `{ "show": true, "position": "top", "formatter": "{c} u" }`;
        const charts = [
          ["v-zero", "zero", vertical(inside), "0 u"],
          ["v-short", "short", vertical(inside), "1 u"],
          ["h-zero", "zero", horizontal(inside), "0 u"],
          ["h-short", "short", horizontal(inside), "1 u"],
          ["out", "short", vertical(top), "1 u"],
        ] as const;
        const tones = ["default", "inverse", "accent"];
        const frames = tones.flatMap((tone, t) =>
          charts.map(
            ([id, name, option], c) =>
              `<bang-frame id="${tone}-${id}" at="${c},${t}"${tone === "default" ? "" : ` tone="${tone}"`}><bang-chart id="${tone}-${id}-chart" highlight-point="${name}" aria-label="${id} sample"><script type="application/json">${option}</script></bang-chart></bang-frame>`,
          ),
        );
        server.virtual.set(
          `chart-contrast-${theme}`,
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><script type="module" src="/dist/index.js"></script></head><body>
<bang-root theme="${theme}">${frames.join("\n")}<bang-path><bang-stop frame="default-v-zero"></bang-stop></bang-path></bang-root></body></html>`,
        );
        const { page } = await open(`virtual/chart-contrast-${theme}.html`, { query: "mode=export" });
        for (const tone of tones) {
          for (const [id, , , text] of charts) {
            const selector = `#${tone}-${id}-chart`;
            const state = await pointChartState(page, selector);
            const vars = await page.evaluate((s) => {
              const cs = getComputedStyle(document.querySelector(s)!);
              const v = (n: string) => cs.getPropertyValue(n).trim();
              return { ink: v("--bang-color-ink"), paper: v("--bang-color-paper"), signal: v("--bang-color-signal-text") };
            }, selector);
            const where = `${theme} ${tone} ${id}`;
            expect(state.summary, where).toMatchObject({ hidden: false, role: "img", label: `${id} sample` });
            expect(state.chartHidden, where).toBe("true");
            const bar = outlined(state);
            expect(bar, where).toHaveLength(1);
            const hollow = contrast(vars.signal, vars.ink) < 1.5;
            expect(same(bar[0].fill, hollow ? vars.paper : vars.signal), where).toBe(true);
            expect(same(bar[0].stroke, hollow ? vars.ink : vars.signal), where).toBe(true);
            if (tone === "accent") expect(hollow, where).toBe(true);
            expect(Math.max(contrast(bar[0].fill, vars.paper), contrast(bar[0].stroke, vars.paper)), where).toBeGreaterThanOrEqual(3);
            const label = state.texts.find((t) => t.text === text && t.shown);
            expect(label, where).toBeDefined();
            const min = tone === "accent" ? 3 : 4.5;
            if (id === "out") {
              expect(contrast(label!.fill, vars.paper), where).toBeGreaterThanOrEqual(min);
              expect(same(label!.fill, hollow ? vars.ink : vars.signal), where).toBe(true);
              continue;
            }
            const background = state.paths.find((p) => p.width !== 6 && p.shown && same(p.fill, bar[0].fill) && p.stroke === "none");
            expect(background, where).toBeDefined();
            expect(contrast(label!.fill, background!.fill), where).toBeGreaterThanOrEqual(min);
            if (id === "v-zero") {
              const o = outer(bar[0].box);
              expect(o[0], where).toBeLessThan(background!.box[0]);
              expect(o[0] + o[2], where).toBeGreaterThan(background!.box[0] + background!.box[2]);
            }
            if (id === "h-zero") {
              const o = outer(bar[0].box);
              expect(o[1], where).toBeLessThan(background!.box[1]);
              expect(o[1] + o[3], where).toBeGreaterThan(background!.box[1] + background!.box[3]);
            }
          }
        }
      });
    }

    it("a point chart at step 0 describes no bar and keeps the values out of the summary", async () => {
      const { page } = await open("chart.html", { query: "mode=export" });
      await go(page, 4, 0);
      const state = await pointChartState(page, "#points");
      expect(state.summary.description).toBe("No bars are visible.");
      expect(state.texts.filter((t) => t.shown && t.text.endsWith(" h"))).toEqual([]);
      const legacy = await pointChartState(page, "#bars");
      expect(legacy.chartHidden).toBeNull();
      expect(legacy.summary.hidden).toBe(true);
      const fixed = await pointChartState(page, "#points-static");
      expect(fixed.summary).toEqual({ hidden: false, role: "img", label: "Static sample", description: "a: 3, b: 6 (highlighted), c: 2" });
    });

    it("AC-CMP-6 fails with a fixed reason that does not echo the JSON", async () => {
      const { page } = await open("chart.html", { query: "mode=export" });
      const report = await ready(page);
      const failure = report.failed.find((f) => f.selector.includes("#broken"));
      expect(failure).toMatchObject({ tag: "bang-chart", reason: "chart option JSON could not be parsed" });
      expect(JSON.stringify(report)).not.toContain("SECRET-VALUE");
    });

    it("AC-CMP-11 rejects unregistered series types", async () => {
      const { page } = await open("chart.html", { query: "mode=export" });
      const report = await ready(page);
      const failure = report.failed.find((f) => f.selector.includes("#unsupported"));
      expect(failure).toMatchObject({ tag: "bang-chart", reason: "chart: unsupported series type: radar" });
    });

    const textStyles = (page: Page, selector: string) =>
      page.evaluate(async (s) => {
        const el = document.querySelector(s) as any;
        await el.renderReady;
        const root = document.querySelector("bang-root") as HTMLElement;
        const probe = document.createElement("span");
        probe.style.color = getComputedStyle(root).getPropertyValue("--bang-color-ink");
        document.body.append(probe);
        const ink = getComputedStyle(probe).color;
        probe.remove();
        const texts = [...el.shadowRoot.querySelectorAll("svg text")].map((t: Element) => {
          const cs = getComputedStyle(t);
          return { text: t.textContent, size: cs.fontSize, fill: cs.fill };
        });
        return { ink, texts };
      }, selector);

    for (const theme of ["light", "dark"]) {
      it(`AC-CMP-12 axis, title and legend text use 28px and the ink color (${theme})`, async () => {
        const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../fixtures/chart.html"), "utf8");
        server.virtual.set(`chart-${theme}`, html.replace('theme="light"', `theme="${theme}"`));
        const { page } = await open(`virtual/chart-${theme}.html`, { query: "mode=export" });
        await go(page, 0, 3);
        const { ink, texts } = await textStyles(page, "#bars");
        const labels = texts.map((t) => t.text);
        for (const expected of ["Growth", "2024", "Year", "North"]) expect(labels).toContain(expected);
        for (const t of texts) {
          expect(t.size, t.text ?? "").toBe("28px");
          expect(t.fill, t.text ?? "").toBe(ink);
        }
      });
    }

    it("AC-CMP-12 an author's axisLabel font size wins", async () => {
      const { page } = await open("chart.html", { query: "mode=export" });
      await go(page, 3, 0);
      const { texts } = await textStyles(page, "#custom-label");
      expect(texts.find((t) => t.text === "Q1")?.size).toBe("36px");
      const yLabel = texts.find((t) => t.text === "1");
      expect(yLabel).toBeDefined();
      expect(yLabel?.size).toBe("28px");
    });
  });
});
