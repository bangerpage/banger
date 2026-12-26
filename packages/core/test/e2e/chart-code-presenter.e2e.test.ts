import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, openDeckIn, serveCore, type CoreServer, type OpenOptions } from "./helpers.js";

let browser: Browser;
let server: CoreServer;
let counter = 0;
const contexts: BrowserContext[] = [];

beforeAll(async () => {
  server = await serveCore();
  browser = await launch();
});

afterAll(async () => {
  await Promise.all(contexts.map((c) => c.close()));
  await browser.close();
  await server.close();
});

async function newContext(reducedMotion?: "reduce"): Promise<BrowserContext> {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, reducedMotion });
  contexts.push(context);
  return context;
}

function serve(root: string): string {
  const name = `case-${counter++}`;
  server.virtual.set(
    name,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><script type="module" src="/dist/index.js"></script></head><body>${root}</body></html>`,
  );
  return `virtual/${name}.html`;
}

async function open(root: string, opts: OpenOptions = {}) {
  const sink = { warnings: [] as string[], errors: [] as string[] };
  const page = await openDeckIn(await newContext(opts.reducedMotion === "reduce" ? "reduce" : undefined), server, serve(root), opts, sink);
  return { page, warnings: sink.warnings };
}

const goto = (page: Page, stop: number, step: number) =>
  page.evaluate(([a, b]) => (document.querySelector("bang-root") as any).goto(a, b), [stop, step]);
const ready = (page: Page): Promise<{ warnings: string[] }> => page.evaluate(() => (document.querySelector("bang-root") as any).ready());

describe("bang-chart", () => {
  const deck = (attrs: string, animation = "") => `<bang-root ${attrs}>
  <bang-frame id="f" at="0,0"><bang-chart step="1"><script type="application/json">
    { ${animation} "xAxis": { "type": "category", "data": ["a", "b"] }, "yAxis": { "type": "value", "max": 10 },
      "series": [{ "type": "bar", ${animation} "data": [3, 5] }, { "type": "bar", ${animation} "data": [2, 6] }] }
  </script></bang-chart></bang-frame>
  <bang-path><bang-stop frame="f"></bang-stop></bang-path>
</bang-root>`;
  const LONG = '"animation": true, "animationDuration": 4000, "animationDurationUpdate": 4000,';
  /** Moves to a step and reports whether the chart animates and how long its drawing took. */
  const step = async (page: Page, n: number) => {
    await goto(page, 0, n);
    return page.evaluate(async () => {
      const chart = document.querySelector("bang-chart") as any;
      const started = performance.now();
      await chart.renderReady;
      return { animates: chart.animationEnabled as boolean, long: performance.now() - started > 2000 };
    });
  };
  const still = { animates: false, long: false };

  it("draws at once where motion is off, whatever the option says", async () => {
    for (const [attrs, opts] of [
      ['motion="none"', {}],
      ["", { reducedMotion: "reduce" as const }],
      ["", { query: "mode=export" }],
      ["", { query: "mode=presenter" }],
    ] as [string, OpenOptions][]) {
      const { page } = await open(deck(attrs, LONG), opts);
      expect(await step(page, 1), `${attrs} ${JSON.stringify(opts)}`).toEqual(still);
    }
  });

  it("follows the m key from the next step on", async () => {
    const { page } = await open(deck("", LONG));
    expect(await step(page, 1)).toEqual({ animates: true, long: true });
    await page.keyboard.press("m");
    await page.keyboard.press("m");
    expect(await step(page, 2)).toEqual(still);
    await page.keyboard.press("m");
    expect(await step(page, 1)).toEqual({ animates: true, long: true });
  });

  it("takes the colors of a theme set while the deck runs", async () => {
    const { page } = await open(deck('theme="light" motion="none"'));
    await step(page, 2);
    const colors = () =>
      page.evaluate(async () => {
        const chart = document.querySelector("bang-chart") as any;
        await (document.querySelector("bang-root") as any).updateComplete;
        await chart.renderReady;
        const probe = document.createElement("span");
        probe.style.color = getComputedStyle(chart).getPropertyValue("--bang-color-ink");
        document.body.append(probe);
        const ink = getComputedStyle(probe).color;
        probe.remove();
        return { ink, texts: [...new Set([...chart.shadowRoot.querySelectorAll("svg text")].map((t) => getComputedStyle(t as Element).fill))] };
      });
    const light = await colors();
    expect(light.texts).toEqual([light.ink]);
    await page.evaluate(() => document.querySelector("bang-root")!.setAttribute("theme", "dark"));
    const dark = await colors();
    expect(dark.ink).not.toBe(light.ink);
    expect(dark.texts).toEqual([dark.ink]);
  });
});

describe("bang-code", () => {
  const deck = (code: string, attrs = "") => `<bang-root theme="light" ${attrs}>
  <bang-frame id="f" at="0,0"><div id="box" style="width:300px">${code}</div></bang-frame>
  <bang-path><bang-stop frame="f"></bang-stop></bang-path>
</bang-root>`;

  it("reports a cut line only while it is cut, and prints it once", async () => {
    const { page, warnings } = await open(deck(`<bang-code><script type="text/plain">const value = "a line of code";</script></bang-code>`));
    const cut = (list: string[]) => list.filter((w) => w.includes("wider than the box and is cut off"));
    const width = (px: number) => page.evaluate((w) => void (document.getElementById("box")!.style.width = `${w}px`), px);
    expect(cut((await ready(page)).warnings)).toHaveLength(1);
    await width(1600);
    expect(cut((await ready(page)).warnings)).toEqual([]);
    await width(250);
    expect(cut((await ready(page)).warnings)).toHaveLength(1);
    expect(cut(warnings)).toHaveLength(1);
  });

  it("keeps the lines not shown yet out of selection and the accessibility tree, except in export", async () => {
    const html = deck(`<bang-code step="1" focus="1|2"><script type="text/plain">first\nsecond\nplain</script></bang-code>`, 'motion="none"');
    const read = (page: Page) =>
      page.evaluate(() => {
        const box = document.querySelector("bang-code")!.shadowRoot!.querySelector(".code")!;
        const selection = getSelection()!;
        const range = document.createRange();
        range.selectNodeContents(box);
        selection.removeAllRanges();
        selection.addRange(range);
        return {
          visibility: [...box.querySelectorAll(".line")].map((l) => getComputedStyle(l).visibility),
          copied: selection.toString().trim().split(/\n+/),
        };
      });
    const { page } = await open(html);
    await goto(page, 0, 0);
    expect(await read(page)).toEqual({ visibility: ["hidden", "hidden", "visible"], copied: ["plain"] });
    await goto(page, 0, 1);
    expect(await read(page)).toEqual({ visibility: ["visible", "hidden", "visible"], copied: ["first", "plain"] });
    const exported = (await open(html, { query: "mode=export" })).page;
    await goto(exported, 0, 0);
    expect((await read(exported)).visibility).toEqual(["visible", "visible", "visible"]);
  });

  it("suggests a syntax name that works for an upper-case lang", async () => {
    const { page } = await open(deck(`<bang-code id="c" lang="TS"><script type="text/plain">a</script></bang-code>`));
    expect((await ready(page)).warnings).toContain('bang-code#c: lang is the page language; write syntax="ts"');
  });
});

describe("presenter window", () => {
  const DECK = `<bang-root theme="light" languages="en ja">
  <bang-frame id="a" at="0,0"><bang-text>A</bang-text></bang-frame>
  <bang-frame id="b" at="1,0"><bang-text>B</bang-text></bang-frame>
  <bang-frame id="c" at="2,0"><bang-text>C</bang-text></bang-frame>
  <bang-path><bang-stop frame="a"></bang-stop><bang-stop frame="b"></bang-stop><bang-stop frame="c"></bang-stop></bang-path>
</bang-root>`;
  const stopOf = (page: Page) => page.evaluate(() => (document.querySelector("bang-root") as any).getState().stop as number);
  const atStop = (page: Page, stop: number) =>
    page.waitForFunction((n) => (document.querySelector("bang-root") as any)?.getState?.().stop === n, stop, { polling: 20, timeout: 5000 });
  const pressP = async (context: BrowserContext, page: Page) => {
    const popup = context.waitForEvent("page");
    await page.keyboard.press("p");
    return popup;
  };

  it("is not loaded again by a second p, nor by a p after the audience window reloads", async () => {
    const context = await newContext();
    const page = await openDeckIn(context, server, serve(DECK));
    const popup = await pressP(context, page);
    await atStop(popup, 0);
    await popup.evaluate(() => void ((window as any).__mark = true));
    const marked = () => popup.evaluate(() => (window as any).__mark === true);
    await page.bringToFront();
    await page.keyboard.press("l");
    await page.keyboard.press("p");
    await page.waitForTimeout(500);
    expect(await marked()).toBe(true);
    await page.reload();
    await atStop(page, 0);
    await page.keyboard.press("p");
    await page.waitForTimeout(500);
    expect(await marked()).toBe(true);
    expect(context.pages()).toHaveLength(2);
  });

  it("opens at the place and language of the audience window already in the group", async () => {
    const context = await newContext();
    const fixture = serve(DECK);
    const page = await openDeckIn(context, server, fixture, { query: "sync=group&lang=en" });
    await goto(page, 2, 0);
    await page.keyboard.press("l");
    const presenter = await openDeckIn(context, server, fixture, { query: "mode=presenter&sync=group&lang=en" });
    await atStop(presenter, 2);
    expect(await presenter.evaluate(() => (document.querySelector("bang-root") as any).getLanguage())).toBe("ja");
    expect(await stopOf(page)).toBe(2);
  });

  it("catches up with a move made while it was loading", async () => {
    const context = await newContext();
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    await context.route("**/dist/index.js", async (route) => {
      if ((route.request().headers().referer ?? "").includes("mode=presenter")) {
        held++;
        await gate;
      }
      await route.continue();
    });
    const page = await openDeckIn(context, server, serve(DECK));
    const popup = await pressP(context, page);
    await expect.poll(() => held).toBe(1);
    await goto(page, 1, 0);
    release();
    await atStop(popup, 1);
    await page.waitForTimeout(200);
    expect(await stopOf(page)).toBe(1);
  });

  it("does not move unrelated windows of the same deck, which have no sync id", async () => {
    const context = await newContext();
    const fixture = serve(DECK);
    const first = await openDeckIn(context, server, fixture, { hash: "#stop=3&step=1" });
    const before = await stopOf(first);
    const second = await openDeckIn(context, server, fixture);
    await second.waitForTimeout(300);
    expect([await stopOf(first), await stopOf(second)]).toEqual([before, 0]);
    expect(before).not.toBe(0);
  });
});
