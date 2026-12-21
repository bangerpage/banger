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

const FACE = (style: string, id = "face") => `<bang-free overlay><div id="${id}" style="position:absolute;width:300px;height:300px;${style}"></div></bang-free>`;

async function open(frame: string, opts: OpenOptions = {}, steps = ""): Promise<Page> {
  const name = `bubble-${counter++}`;
  server.virtual.set(
    name,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><script type="module" src="/dist/index.js"></script></head><body><bang-root><bang-frame id="a">${frame}</bang-frame><bang-path><bang-stop frame="a"${steps}></bang-stop></bang-path></bang-root></body></html>`,
  );
  const d = await openDeck(browser, server, `virtual/${name}.html`, { query: "mode=export", ...opts });
  opened.push(d);
  return d.page;
}

const warnings = (p: Page) =>
  p.evaluate(async () => ((await (document.querySelector("bang-root") as any).ready()) as { warnings: string[] }).warnings.filter((w) => w.includes("bang-bubble")));

/** The balloon's box, its words' box and the tail's tip (or the last dot), in the frame's px. */
const look = (p: Page) =>
  p.evaluate(() => {
    const frame = document.querySelector<HTMLElement>("bang-frame")!;
    const outer = frame.getBoundingClientRect();
    const scale = outer.width / frame.offsetWidth;
    const rect = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { x: (r.left - outer.left) / scale, y: (r.top - outer.top) / scale, w: r.width / scale, h: r.height / scale };
    };
    const bubble = document.querySelector<HTMLElement>("bang-bubble")!;
    const own = rect(bubble);
    const path = bubble.shadowRoot!.querySelector("path")!.getAttribute("d")!;
    const [tx, ty] = path.slice(1).split("L")[0].split(/[ A]/).map(Number);
    const dots = [...bubble.shadowRoot!.querySelectorAll("circle")].map((c) => ({ x: own.x + Number(c.getAttribute("cx")), y: own.y + Number(c.getAttribute("cy")) }));
    return { own, words: rect(bubble.shadowRoot!.querySelector(".words")!), tail: path.includes("L") ? { x: own.x + tx, y: own.y + ty } : null, dots };
  });

describe("bang-bubble", () => {
  it("centres the balloon on at and ends the tail inside the speaker", async () => {
    const p = await open(`${FACE("left:1500px;top:700px")}<bang-bubble from="face" at="800,400"><bang-title size="xl">Hello there</bang-title></bang-bubble>`);
    expect(await warnings(p)).toEqual([]);
    const { own, words, tail } = await look(p);
    expect(own.x + own.w / 2).toBeCloseTo(800, 0);
    expect(own.y + own.h / 2).toBeCloseTo(400, 0);
    expect(own.w).toBeGreaterThan(words.w * 1.3);
    expect(tail!.x).toBeGreaterThan(1500);
    expect(tail!.x).toBeLessThan(1800);
    expect(tail!.y).toBeGreaterThan(700);
    expect(tail!.y).toBeLessThan(1000);
  });

  it("ends the tail exactly at from-at, at any zoom", async () => {
    for (const viewport of [{ width: 1920, height: 1080 }, { width: 700, height: 500 }]) {
      const p = await open(`${FACE("left:1500px;top:700px")}<bang-bubble from="face" from-at="20%,50%" at="800,400" box="900,500"><bang-text size="l">Hi</bang-text></bang-bubble>`, { viewport });
      expect(await warnings(p)).toEqual([]);
      const { own, tail } = await look(p);
      expect(own.w).toBeCloseTo(900, 0);
      expect(own.h).toBeCloseTo(500, 0);
      expect(Math.abs(tail!.x - 1560)).toBeLessThan(2);
      expect(Math.abs(tail!.y - 850)).toBeLessThan(2);
    }
  });

  it("draws three dots for a thought", async () => {
    const p = await open(`${FACE("left:1500px;top:700px")}<bang-bubble from="face" kind="thought" at="800,400"><bang-text size="l">Hmm</bang-text></bang-bubble>`);
    await warnings(p);
    const { dots, tail } = await look(p);
    expect(tail).toBeNull();
    expect(dots).toHaveLength(3);
    expect(dots[2].x).toBeLessThan(1500);
  });

  it("draws a round or shout outline around the words, with the tail still reaching the speaker", async () => {
    for (const [shape, corners] of [["round", 36], ["shout", 6]] as const) {
      const p = await open(`${FACE("left:1500px;top:700px")}<bang-bubble from="face" at="800,400" shape="${shape}"><bang-title size="xl">Hello there</bang-title></bang-bubble>`);
      expect(await warnings(p)).toEqual([]);
      const { own, words, tail } = await look(p);
      expect(own.x + own.w / 2).toBeCloseTo(800, 0);
      expect(words.x - own.x, shape).toBeGreaterThan(20);
      expect(words.y - own.y, shape).toBeGreaterThan(10);
      expect(tail!.x, shape).toBeGreaterThan(1500);
      expect(tail!.y, shape).toBeGreaterThan(700);
      const path = await p.evaluate(() => document.querySelector("bang-bubble")!.shadowRoot!.querySelector("path")!.getAttribute("d")!);
      expect(path, shape).not.toContain("A");
      // The tip, the two sides of the tail's base, and the corners that are not cut away by the base.
      expect(path.split("L").length, shape).toBeGreaterThan(corners - 4);
    }
  });

  it("stops a short tail after a stub pointing at a speaker far away", async () => {
    const p = await open(`${FACE("left:1500px;top:700px")}<bang-bubble from="face" at="600,300" tail="short"><bang-title size="xl">Hello there</bang-title></bang-bubble>`);
    expect(await warnings(p)).toEqual([]);
    const { own, tail } = await look(p);
    const centre = { x: own.x + own.w / 2, y: own.y + own.h / 2 };
    // Past the balloon's edge, but well short of the speaker, on the line from the balloon's centre to the speaker's.
    expect(tail!.x).toBeGreaterThan(own.x + own.w * 0.6);
    expect(tail!.x).toBeLessThan(1400);
    const slope = (850 - centre.y) / (1650 - centre.x);
    expect(Math.abs(tail!.y - centre.y - slope * (tail!.x - centre.x))).toBeLessThan(30);
    expect(Math.hypot(tail!.x - centre.x, tail!.y - centre.y)).toBeLessThan(Math.hypot(own.w / 2, own.h / 2) + 72);
  });

  it("takes its place in the layout without at, and wraps words that are too long", async () => {
    const long = "A long sentence that has to wrap inside its own balloon. ".repeat(4);
    const p = await open(`<bang-title id="t">Title</bang-title><bang-bubble from="t"><bang-text size="m">${long}</bang-text></bang-bubble>`);
    expect(await warnings(p)).toEqual([]);
    const { own, tail } = await look(p);
    expect(own.x).toBeGreaterThanOrEqual(95);
    expect(own.x + own.w).toBeLessThanOrEqual(1825);
    expect(tail).not.toBeNull();
  });

  it("leaves a title where it is when a placed balloon follows", async () => {
    const at = async (extra: string) => {
      const p = await open(`<bang-title>Title</bang-title><bang-text>Body</bang-text>${extra}`);
      return p.evaluate(() => [...document.querySelectorAll("bang-title, bang-frame > bang-text")].map((e) => Math.round(e.getBoundingClientRect().top)));
    };
    expect(await at('<bang-bubble at="1200,700"><bang-text>Hi</bang-text></bang-bubble>')).toEqual(await at(""));
  });

  it("draws the tail for where it settles when it enters with data-effect", async () => {
    const p = await open(
      `${FACE("left:1500px;top:700px")}<bang-bubble from="face" from-at="20%,50%" at="800,400" data-step="1" data-effect="slide-left"><bang-text size="l">Hi</bang-text></bang-bubble>`,
      { query: "" },
      ' steps="1"',
    );
    await p.evaluate(() => (document.querySelector("bang-root") as any).goto(0, 1));
    await p.waitForTimeout(600);
    const { tail } = await look(p);
    expect(Math.abs(tail!.x - 1560)).toBeLessThan(3);
  });

  it("draws the tail for where it settles when a placed balloon pops in", async () => {
    const p = await open(
      `${FACE("left:1500px;top:700px")}<bang-bubble from="face" from-at="20%,50%" at="800,400" data-step="1" data-effect="pop"><bang-title size="2xl">What is new<br>in this version?</bang-title></bang-bubble>`,
      { query: "" },
      ' steps="1"',
    );
    await p.evaluate(() => (document.querySelector("bang-root") as any).goto(0, 1));
    await p.waitForTimeout(600);
    const { tail } = await look(p);
    expect(Math.abs(tail!.x - 1560)).toBeLessThan(3);
    expect(Math.abs(tail!.y - 850)).toBeLessThan(3);
  });

  it("warns about what it cannot draw", async () => {
    const cases: [string, RegExp][] = [
      ['<bang-bubble from="nobody" at="800,400"><bang-text>Hi</bang-text></bang-bubble>', /does not match any element/],
      ['<bang-bubble at="middle"><bang-text>Hi</bang-text></bang-bubble>', /not "x,y" in px/],
      ['<bang-bubble at="40,400"><bang-text size="xl">Hello there</bang-text></bang-bubble>', /passes the edge of the frame/],
      [`${FACE("left:700px;top:300px")}<bang-bubble from="face" at="850,450" box="900,600"><bang-text>Hi</bang-text></bang-bubble>`, /covers the point/],
      ['<bang-text id="late" data-step="2">Me</bang-text><bang-bubble from="late" data-step="1"><bang-text>Hi</bang-text></bang-bubble>', /appears at step 1 but/],
    ];
    const got = await Promise.all(cases.map(async ([frame]) => warnings(await open(frame, {}, ' steps="2"'))));
    got.forEach((w, i) => {
      expect(w, cases[i][0]).toHaveLength(1);
      expect(w[0]).toMatch(cases[i][1]);
    });
  });
});
