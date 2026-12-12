import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, openDeck, serveCore, type CoreServer, type Deck, type OpenOptions } from "./helpers.js";

let browser: Browser;
let server: CoreServer;
const opened: Deck[] = [];
let counter = 0;

beforeAll(async () => {
  server = await serveCore();
  browser = await launch();
});

afterAll(async () => {
  await Promise.all(opened.map((d) => d.context.close()));
  await browser.close();
  await server.close();
});

const HEAD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><script type="module" src="/dist/index.js"></script></head><body>`;

async function open(body: string, opts: OpenOptions = {}): Promise<Deck> {
  const name = `motion-${counter++}`;
  server.virtual.set(name, `${HEAD}${body}</body></html>`);
  const d = await openDeck(browser, server, `virtual/${name}.html`, opts);
  opened.push(d);
  return d;
}

type Report = { ok: boolean; warnings: string[] };
const call = (p: Page, expr: string) =>
  p.evaluate(`(async () => { const root = document.querySelector("bang-root"); return ${expr}; })()`);
const timeGoto = (p: Page, index: number) =>
  call(p, `(async () => { const t = performance.now(); await root.goto(${index}); return performance.now() - t; })()`) as Promise<number>;
const timeOverview = (p: Page, on: boolean) =>
  call(p, `(async () => { const t = performance.now(); await root.overview(${on}); return performance.now() - t; })()`) as Promise<number>;
const ready = (p: Page) => p.evaluate(() => (document.querySelector("bang-root") as any).ready() as Promise<Report>);
const goto = (p: Page, stop: number, step: number) => call(p, `root.goto(${stop}, ${step})`);
const canvasTransform = (p: Page) =>
  p.evaluate(() => getComputedStyle(document.querySelector("bang-root")!.shadowRoot!.querySelector(".canvas")!).transform);
const rootVar = (p: Page, name: string) =>
  p.evaluate((n) => (document.querySelector("bang-root") as HTMLElement).style.getPropertyValue(n), name);
const style = (p: Page, sel: string) =>
  p.evaluate(
    (s) => {
      const cs = getComputedStyle(document.querySelector(s)!);
      return { translate: cs.translate, scale: cs.scale, duration: cs.transitionDuration, property: cs.transitionProperty };
    },
    sel,
  );

const frames = `<bang-frame id="a" at="0,0"><bang-title>A</bang-title></bang-frame><bang-frame id="b" at="1,0"><bang-title>B</bang-title></bang-frame><bang-frame id="c" at="2,0"><bang-title>C</bang-title></bang-frame>`;
const stops = (attrs: [string, string, string]) =>
  `<bang-path><bang-stop frame="a"></bang-stop><bang-stop frame="b" ${attrs[0]}></bang-stop><bang-stop frame="c" ${attrs[1]}></bang-stop><bang-stop frame="a" ${attrs[2]}></bang-stop></bang-path>`;
const camDeck = (rootAttrs: string, attrs: [string, string, string]) => `<bang-root ${rootAttrs}>${frames}${stops(attrs)}</bang-root>`;

describe("bang-stop motion", () => {
  it("AC-MOTION-1 arrives by cut, swift and smooth as each stop says", async () => {
    const { page } = await open(camDeck("", ['motion="none"', 'motion="swift"', 'motion="smooth"']));
    const start = await canvasTransform(page);
    expect(await timeGoto(page, 1)).toBeLessThan(100);
    const atB = await canvasTransform(page);
    expect(atB).not.toBe(start);
    const swift = await timeGoto(page, 2);
    expect(swift).toBeGreaterThanOrEqual(150);
    expect(swift).toBeLessThan(390);
    expect(await canvasTransform(page)).not.toBe(atB);
    expect(await timeGoto(page, 0)).toBeGreaterThanOrEqual(390);
    expect(await canvasTransform(page)).toBe(start);
    const back = await timeGoto(page, 1);
    expect(back).toBeLessThan(100);
    expect(await canvasTransform(page)).toBe(atB);
  });

  it("AC-MOTION-2 warns once about an unknown motion and follows bang-root; every stop kind keeps motion", async () => {
    const d = await open(
      `<bang-root>${frames}<bang-path><bang-stop frame="a"></bang-stop><bang-stop frame="b" motion="fast"></bang-stop><bang-stop frame="missing" motion="none"></bang-stop><bang-stop overview motion="none"></bang-stop></bang-path></bang-root>`,
    );
    expect(await timeGoto(d.page, 1)).toBeGreaterThanOrEqual(390);
    const report = await ready(d.page);
    expect(report.warnings.filter((w) => w.includes('motion="fast"'))).toHaveLength(1);
    expect(d.warnings.filter((w) => w.includes('motion="fast"'))).toHaveLength(1);
    // The stop on a missing frame becomes an overview and still cuts.
    expect(await timeGoto(d.page, 2)).toBeLessThan(100);
    expect(await timeGoto(d.page, 3)).toBeLessThan(100);
  });

  it("AC-MOTION-3 lets m and reduced motion win, and a stop beat bang-root", async () => {
    const m = await open(camDeck("", ['motion="swift"', 'motion="smooth"', ""]));
    await m.page.keyboard.press("m");
    await m.page.keyboard.press("m");
    expect(await rootVar(m.page, "--bang-duration-fast")).toBe("0s");
    expect(await timeGoto(m.page, 1)).toBeLessThan(100);
    expect(await timeGoto(m.page, 2)).toBeLessThan(100);

    const reduced = await open(camDeck("", ['motion="smooth"', "", ""]), { reducedMotion: "reduce" });
    expect(await timeGoto(reduced.page, 1)).toBeLessThan(100);

    const none = await open(camDeck('motion="none"', ['motion="smooth"', "", ""]));
    expect(await timeGoto(none.page, 1)).toBeGreaterThanOrEqual(390);
    expect(await timeGoto(none.page, 2)).toBeLessThan(100);
  });

  it("AC-MOTION-4 leaves the fade tokens alone and sends overview moves by the right motion", async () => {
    const smooth = await open(camDeck("", ['motion="none"', 'motion="none"', ""]));
    expect(await rootVar(smooth.page, "--bang-duration-fast")).toBe("");
    expect(await rootVar(smooth.page, "--bang-duration-slow")).toBe("");

    const none = await open(camDeck('motion="none"', ['motion="smooth"', "", ""]));
    expect(await rootVar(none.page, "--bang-duration-fast")).toBe("0s");
    expect(await rootVar(none.page, "--bang-duration-slow")).toBe("0s");

    const ov = await open(camDeck("", ['motion="none"', "", ""]));
    await timeGoto(ov.page, 1);
    expect(await timeOverview(ov.page, true)).toBeGreaterThanOrEqual(390);
    expect(await timeOverview(ov.page, false)).toBeLessThan(100);
  });
});

const effects = ["rise", "slide-left", "slide-right", "pop"] as const;
const effectFrame = `<bang-frame id="a" at="0,0"><bang-title>A</bang-title>${effects
  .map((e) => `<bang-text id="${e}" data-step="1" data-effect="${e}">${e}</bang-text>`)
  .join("")}<bang-text id="plain" data-step="1">plain</bang-text></bang-frame>`;
const effectDeck = (rootAttrs = "") => `<bang-root ${rootAttrs}>${effectFrame}<bang-path><bang-stop frame="a" steps="1"></bang-stop></bang-path></bang-root>`;
const POSED = { rise: "translate", "slide-left": "translate", "slide-right": "translate", pop: "scale" } as const;

describe("data-effect", () => {
  it("AC-MOTION-5 holds a pose while hidden and eases back to none, and only effects change the transition", async () => {
    const { page } = await open(effectDeck());
    await goto(page, 0, 0);
    for (const e of effects) {
      const s = await style(page, `#${e}`);
      expect(s[POSED[e]]).not.toBe("none");
      expect(s.property).toContain("translate");
    }
    expect((await style(page, "#plain")).property).toBe("opacity, visibility");
    const hidden = await Promise.all(effects.map((e) => style(page, `#${e}`)));
    await goto(page, 0, 1);
    await page.waitForTimeout(500);
    for (const e of effects) {
      const s = await style(page, `#${e}`);
      expect(s.translate).toBe("none");
      expect(s.scale).toBe("none");
    }
    await goto(page, 0, 0);
    await page.waitForTimeout(500);
    expect(await Promise.all(effects.map((e) => style(page, `#${e}`)))).toEqual(hidden);
  });

  it("AC-MOTION-5 lands on the same pose when jumping straight to a later step from another stop", async () => {
    const { page } = await open(
      `<bang-root>${effectFrame}<bang-frame id="b" at="1,0"><bang-title>B</bang-title></bang-frame><bang-path><bang-stop frame="a" steps="1"></bang-stop><bang-stop frame="b"></bang-stop></bang-path></bang-root>`,
    );
    await goto(page, 1, 0);
    await goto(page, 0, 1);
    await page.waitForTimeout(500);
    for (const e of effects) {
      const s = await style(page, `#${e}`);
      expect(s.translate).toBe("none");
      expect(s.scale).toBe("none");
    }
    await goto(page, 1, 0);
    await goto(page, 0, 0);
    await page.waitForTimeout(500);
    for (const e of effects) {
      expect((await style(page, `#${e}`))[POSED[e]]).not.toBe("none");
    }
  });

  it("hides the steps of the first stop at once on load, without a fade or a move", async () => {
    const watch = `<script>window.__anims=[];new MutationObserver((ms)=>{for(const m of ms){const t=m.target;if(t.hasAttribute("data-bang-hidden"))requestAnimationFrame(()=>window.__anims.push(t.getAnimations().length));}}).observe(document.documentElement,{subtree:true,attributes:true,attributeFilter:["data-bang-hidden"]});</script>`;
    const { page } = await open(`${watch}${effectDeck()}`);
    await ready(page);
    await page.waitForTimeout(100);
    const anims = (await page.evaluate(() => (window as any).__anims)) as number[];
    expect(anims.length).toBe(effects.length + 1);
    expect(anims.every((n) => n === 0)).toBe(true);
    expect(await page.evaluate(() => document.querySelector("bang-root")!.hasAttribute("data-bang-settling"))).toBe(false);
    const later = await call(
      page,
      `(async () => { void root.goto(0, 1); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return document.getElementById("rise").getAnimations().length; })()`,
    );
    expect(later).toBeGreaterThan(0);
  });

  it("AC-MOTION-6 stops the motion in export, reduced motion, m none and bang-root none", async () => {
    const exp = await open(effectDeck(), { query: "mode=export" });
    await goto(exp.page, 0, 0);
    for (const e of effects) {
      const s = await style(exp.page, `#${e}`);
      expect(s.translate).toBe("none");
      expect(s.scale).toBe("none");
      expect(s.duration.split(", ")).toEqual(["0s", "0s", "0s", "0s"]);
    }

    for (const d of [
      await open(effectDeck(), { reducedMotion: "reduce" }),
      await open(effectDeck('motion="none"')),
    ]) {
      expect((await style(d.page, "#rise")).duration.split(", ")).toEqual(["0s", "0s", "0s", "0s"]);
    }
    const m = await open(effectDeck());
    await m.page.keyboard.press("m");
    await m.page.keyboard.press("m");
    expect((await style(m.page, "#rise")).duration.split(", ")).toEqual(["0s", "0s", "0s", "0s"]);
  });

  it("AC-MOTION-6 raises no margin warning when an earlier stop on the frame hides a moved element", async () => {
    const d = await open(
      `<bang-root><bang-frame id="a"><bang-title>A</bang-title><bang-text id="late" data-step="1" data-effect="slide-right">late</bang-text></bang-frame><bang-path><bang-stop frame="a" steps="0"></bang-stop><bang-stop frame="a" steps="1"></bang-stop></bang-path></bang-root>`,
      { query: "mode=export" },
    );
    const report = await ready(d.page);
    expect(report.warnings.filter((w) => w.includes("does not fit"))).toEqual([]);
  });

  it("AC-MOTION-7 reports each misuse once and nothing for a correct deck", async () => {
    const bad = await open(
      `<bang-root><bang-frame id="a"><bang-title>A</bang-title>` +
        `<bang-text id="unknown" data-step="1" data-effect="slide">u</bang-text>` +
        `<bang-text id="nostep" data-effect="rise">n</bang-text>` +
        `<bang-text id="pentarget" data-step="1" data-effect="pop"><span id="inner">i</span></bang-text>` +
        `<bang-text id="focused" data-step="1" data-effect="rise">f</bang-text>` +
        `<bang-pen id="pen1" data-step="1" data-effect="rise" target="nostep"></bang-pen>` +
        `<bang-pen id="pen2" data-step="1" target="inner"></bang-pen>` +
        `</bang-frame><bang-path><bang-stop frame="a" focus="focused" steps="1"></bang-stop></bang-path></bang-root>`,
      { query: "mode=export" },
    );
    const w = (await ready(bad.page)).warnings;
    const has = (s: string) => w.filter((x) => x.includes(s));
    expect(has('data-effect="slide"')).toHaveLength(1);
    expect(has("without data-step")).toHaveLength(1);
    expect(has("no effect on a bang-pen")).toHaveLength(1);
    expect(has('target="inner" is, or is inside')).toHaveLength(1);
    expect(has('focus="focused" is, or is inside')).toHaveLength(1);

    const good = await open(effectDeck(), { query: "mode=export" });
    expect((await ready(good.page)).warnings.filter((x) => x.includes("data-effect"))).toEqual([]);
  });
});
