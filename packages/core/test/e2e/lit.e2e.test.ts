import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, openDeck, serveCore, type CoreServer, type Deck, type OpenOptions } from "./helpers.js";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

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

async function open(body: string, opts: OpenOptions = {}): Promise<Page> {
  const name = `lit-${counter++}`;
  server.virtual.set(name, `${HEAD}${body}</body></html>`);
  const d = await openDeck(browser, server, `virtual/${name}.html`, { query: "mode=export", ...opts });
  opened.push(d);
  return d.page;
}

type Report = { ok: boolean; warnings: string[] };
const goto = (p: Page, stop: number, step: number | "last") =>
  p.evaluate(async ([s, t]) => (document.querySelector("bang-root") as any).goto(s, t), [stop, step] as const);
const ready = (p: Page) => p.evaluate(() => (document.querySelector("bang-root") as any).ready() as Promise<Report>);
const opacity = (p: Page, sel: string) => p.evaluate((s) => Number(getComputedStyle(document.querySelector(s)!).opacity), sel);
const opacities = (p: Page, sels: string[]) => p.evaluate((ss) => ss.map((s) => Number(getComputedStyle(document.querySelector(s)!).opacity)), sels);
const path = (p: Page) => p.evaluate(() => (document.querySelector("bang-root") as any).getPath() as { steps?: number }[]);

const frame = (inner: string, attrs = "") => `<bang-frame id="a" ${attrs}><bang-title>T</bang-title>${inner}</bang-frame>`;
const deck = (frames: string, stops = '<bang-stop frame="a" steps="3"></bang-stop>') =>
  `<bang-root>${frames}<bang-path>${stops}</bang-path></bang-root>`;

describe("data-lit", () => {
  it("AC-LIT-1 fades outside the range and returns when stepping back or jumping", async () => {
    const p = await open(
      deck(frame(`<bang-text id="open" data-lit="2">x</bang-text><bang-text id="range" data-lit="2-3">y</bang-text><bang-text id="zero" data-lit="0-1">z</bang-text>`)),
    );
    const sels = ["#open", "#range", "#zero"];
    await goto(p, 0, 0);
    expect(await opacities(p, sels)).toEqual([0.5, 0.5, 1]);
    await goto(p, 0, 2);
    expect(await opacities(p, sels)).toEqual([1, 1, 0.5]);
    await goto(p, 0, 3);
    expect(await opacities(p, sels)).toEqual([1, 1, 0.5]);
    await goto(p, 0, 1);
    expect(await opacities(p, sels)).toEqual([0.5, 0.5, 1]);
  });

  it("AC-LIT-1 gives the same picture when jumping across stops and back", async () => {
    const p = await open(
      deck(
        frame(`<bang-text id="t" data-lit="2">x</bang-text>`) + `<bang-frame id="b"><bang-title>B</bang-title></bang-frame>`,
        '<bang-stop frame="a" steps="3"></bang-stop><bang-stop frame="b"></bang-stop>',
      ),
    );
    await goto(p, 0, 3);
    expect(await opacity(p, "#t")).toBe(1);
    await goto(p, 1, 0);
    await goto(p, 0, 1);
    expect(await opacity(p, "#t")).toBe(0.5);
    await goto(p, 1, 0);
    await goto(p, 0, 3);
    expect(await opacity(p, "#t")).toBe(1);
  });

  it("AC-LIT-1 range ends: a closed range fades again after its last step", async () => {
    const p = await open(deck(frame(`<bang-text id="r" data-lit="1-1">y</bang-text>`), '<bang-stop frame="a" steps="2"></bang-stop>'));
    await goto(p, 0, 1);
    expect(await opacity(p, "#r")).toBe(1);
    await goto(p, 0, 2);
    expect(await opacity(p, "#r")).toBe(0.5);
  });

  it("AC-LIT-2 data-step hides first, then data-lit applies", async () => {
    const p = await open(deck(frame(`<bang-text id="t" data-step="1" data-lit="2">x</bang-text>`)));
    await goto(p, 0, 0);
    expect(await opacity(p, "#t")).toBe(0);
    await goto(p, 0, 1);
    expect(await opacity(p, "#t")).toBe(0.5);
    await goto(p, 0, 2);
    expect(await opacity(p, "#t")).toBe(1);
  });

  it("AC-LIT-3 the spotlight wins while it lasts and the lit state returns after", async () => {
    const p = await open(
      deck(
        frame(`<bang-text id="t" data-lit="2">x</bang-text><bang-text id="other">o</bang-text>`),
        '<bang-stop frame="a" focus="other" steps="0"></bang-stop><bang-stop frame="a" steps="0"></bang-stop>',
      ),
    );
    await goto(p, 0, 0);
    expect(await opacity(p, "#t")).toBeCloseTo(0.16, 2);
    expect(await p.evaluate(() => document.querySelector("#t")!.hasAttribute("data-bang-faded"))).toBe(true);
    await goto(p, 1, 0);
    expect(await opacity(p, "#t")).toBe(0.5);
  });

  it("AC-LIT-3 a pending=hide item stays at 0 under the spotlight, pending=fade shows at 0.16", async () => {
    const list = (pending: string) =>
      deck(
        frame(`<bang-list id="l" step="1" ${pending}><li id="i1">a</li><li id="i2">b</li></bang-list>`),
        '<bang-stop frame="a" focus="i1" steps="0"></bang-stop>',
      );
    const hide = await open(list(""));
    await goto(hide, 0, 0);
    expect(await opacity(hide, "#i2")).toBe(0);
    const fade = await open(list('pending="fade"'));
    await goto(fade, 0, 0);
    expect(await opacity(fade, "#i2")).toBeCloseTo(0.16, 2);
  });

  it("AC-LIT-4 counts the last named step and ignores other languages", async () => {
    const one = await open(deck(frame(`<bang-text data-lit="2-3">x</bang-text>`), '<bang-stop frame="a"></bang-stop>'));
    expect((await path(one))[0].steps).toBe(3);
    const two = await open(deck(frame(`<bang-text data-lit="2">x</bang-text>`), '<bang-stop frame="a"></bang-stop>'));
    expect((await path(two))[0].steps).toBe(2);
    const short = await open(deck(frame(`<bang-text data-lit="3">x</bang-text>`), '<bang-stop frame="a" steps="1"></bang-stop>'));
    expect((await ready(short)).warnings.some((w) => w.includes("needs 3 steps"))).toBe(true);
    const langs = await open(
      `<bang-root languages="ja en">${frame(`<bang-text lang="en" data-lit="5">x</bang-text><bang-text lang="ja">y</bang-text>`)}<bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root>`,
    );
    expect((await path(langs))[0].steps).toBe(0);
  });

  it("AC-LIT-5 a parent's data-lit follows only the parent's own steps", async () => {
    const p = await open(
      `<bang-root><bang-frame id="par" at="0,0" span="2,2"><bang-title>P</bang-title><bang-text id="pt" data-lit="1">p</bang-text>
        <bang-frame id="kid" at="0,1"><bang-text id="kt" data-lit="2">k</bang-text></bang-frame></bang-frame>
        <bang-path><bang-stop frame="par" steps="2"></bang-stop><bang-stop frame="kid" steps="2"></bang-stop></bang-path></bang-root>`,
    );
    await goto(p, 0, 0);
    expect(await opacities(p, ["#pt", "#kt"])).toEqual([0.5, 0.5]);
    await goto(p, 0, 2);
    expect(await opacities(p, ["#pt", "#kt"])).toEqual([1, 0.5]);
    await goto(p, 1, 0);
    expect(await opacity(p, "#kt")).toBe(0.5);
    await goto(p, 1, 2);
    expect(await opacity(p, "#kt")).toBe(1);
  });

  it("AC-LIT-6 reports invalid values and keeps the element solid", async () => {
    const p = await open(
      deck(frame(`<bang-text id="bad" data-lit="2-1">x</bang-text><bang-text id="word" data-lit="x">y</bang-text>`), '<bang-stop frame="a" steps="0"></bang-stop>').replace(
        '<bang-frame id="a" >',
        '<bang-frame id="a" data-lit="1">',
      ),
    );
    const r = await ready(p);
    expect(r.warnings.some((w) => w.includes('data-lit="2-1" is not "n" or "n-m"'))).toBe(true);
    expect(r.warnings.some((w) => w.includes('data-lit="x" is not "n" or "n-m"'))).toBe(true);
    expect(r.warnings.some((w) => w.includes("has no effect on a bang-frame"))).toBe(true);
    expect(await opacities(p, ["#bad", "#word"])).toEqual([1, 1]);
    const good = await open(deck(frame(`<bang-text data-lit="1-2">x</bang-text>`), '<bang-stop frame="a" steps="2"></bang-stop>'));
    expect((await ready(good)).warnings.filter((w) => w.includes("data-lit"))).toEqual([]);
  });

  it("AC-LIT-7 transitions follow the motion preference", async () => {
    const body = deck(frame(`<bang-text id="t" data-lit="1">x</bang-text>`));
    const duration = (p: Page) => p.evaluate(() => getComputedStyle(document.querySelector("#t")!).transitionDuration.split(", ")[0]);
    expect(await duration(await open(body, { query: "mode=export" }))).toBe("0s");
    expect(await duration(await open(body.replace("<bang-root>", '<bang-root motion="none">'), { query: "" }))).toBe("0s");
    expect(await duration(await open(body, { query: "", reducedMotion: "reduce" }))).toBe("0s");
    expect(await duration(await open(body, { query: "" }))).not.toBe("0s");
  });

  it("AC-LIT-7 a heading faded by data-lit is still counted by the seen-size diagnostic", async () => {
    const p = await open(
      `<bang-root theme="light"><bang-frame id="p" span="4,3"><bang-title id="head" size="l" data-lit="2">Whole</bang-title>
        <bang-frame id="left" at="0,1" span="2,2"><bang-title size="xl">Left</bang-title></bang-frame></bang-frame>
        <bang-path><bang-stop frame="p" steps="2"></bang-stop><bang-stop frame="left"></bang-stop></bang-path></bang-root>`,
    );
    await goto(p, 0, 0);
    expect(await opacity(p, "#head")).toBe(0.5);
    const r = await p.evaluate(async () => {
      const root = document.querySelector("bang-root") as any;
      await root.goto(0, 0);
      return root.ready() as Promise<{ diagnostics?: { code: string; severity: string; target?: { selector: string } }[] }>;
    });
    const hit = (r.diagnostics ?? []).filter((d) => d.code === "seen-size" && d.severity === "warning");
    expect(hit.map((d) => d.target?.selector)).toEqual(["bang-title#head"]);
  });
});

describe("bang-list pending", () => {
  const list = (attrs: string, items = '<li id="i1">a</li><li id="i2">b</li><li id="i3">c</li>') =>
    deck(frame(`<bang-list id="l" step="1" ${attrs}>${items}</bang-list>`));

  it("AC-LIT-8 fade shows unreached items at 0.5 and hide keeps 0", async () => {
    const fade = await open(list('pending="fade"'));
    await goto(fade, 0, 0);
    expect(await opacities(fade, ["#i1", "#i2", "#i3"])).toEqual([0.5, 0.5, 0.5]);
    await goto(fade, 0, 2);
    expect(await opacities(fade, ["#i1", "#i2", "#i3"])).toEqual([1, 1, 0.5]);
    for (const attrs of ["", 'pending="hide"', 'pending="x"']) {
      const p = await open(list(attrs));
      await goto(p, 0, 1);
      expect(await opacities(p, ["#i1", "#i2"]), attrs).toEqual([1, 0]);
      if (attrs.includes("x")) expect((await ready(p)).warnings.some((w) => w.includes('pending="x"'))).toBe(true);
    }
  });

  it("AC-LIT-8 data-lit on an li and pending fade both give 0.5, not 0.25", async () => {
    const p = await open(list('pending="fade"', '<li id="i1" data-lit="1-1">a</li><li id="i2" data-lit="2-2">b</li>'));
    await goto(p, 0, 0);
    expect(await opacities(p, ["#i1", "#i2"])).toEqual([0.5, 0.5]);
    await goto(p, 0, 2);
    expect(await opacities(p, ["#i1", "#i2"])).toEqual([0.5, 1]);
  });

  it("AC-LIT-8 a nested list follows its previous item and warns about pending", async () => {
    const p = await open(list("pending=\"fade\"", '<li id="i1">a</li><bang-list id="n" pending="hide"><li>x</li></bang-list><li id="i2">b</li>'));
    await goto(p, 0, 0);
    expect(await opacity(p, "#n")).toBe(0.5);
    await goto(p, 0, 1);
    expect(await opacity(p, "#n")).toBe(1);
    expect((await ready(p)).warnings.some((w) => w.includes("its tone, step and pending are ignored"))).toBe(true);
  });

  it("AC-LIT-13 an li with data-step shows only when both are satisfied, in any update order", async () => {
    const p = await open(list("", '<li id="i1">a</li><li id="i2" data-step="3">b</li><li id="i3">c</li>'));
    const state = () => opacities(p, ["#i1", "#i2", "#i3"]);
    await goto(p, 0, 2);
    expect(await state()).toEqual([1, 0, 0]);
    await goto(p, 0, 3);
    expect(await state()).toEqual([1, 1, 1]);
    await p.evaluate(() => (document.querySelector("#l") as any).requestUpdate());
    await p.evaluate(() => (document.querySelector("#l") as any).updateComplete);
    expect(await state()).toEqual([1, 1, 1]);
    await goto(p, 0, 1);
    await p.evaluate(() => (document.querySelector("#l") as any).requestUpdate());
    await p.evaluate(() => (document.querySelector("#l") as any).updateComplete);
    expect(await state()).toEqual([1, 0, 0]);
  });

  it("AC-LIT-13 an li stays hidden when only its data-step is met", async () => {
    const p = await open(list("", '<li id="i1">a</li><li id="i2">b</li><li id="i3" data-step="1">c</li>'));
    await goto(p, 0, 2);
    expect(await opacities(p, ["#i1", "#i2", "#i3"])).toEqual([1, 1, 0]);
    await goto(p, 0, 3);
    expect(await opacity(p, "#i3")).toBe(1);
  });

  it("AC-LIT-13 a nested list follows the previous li's serial number, not its attributes, also after a language switch", async () => {
    const p = await open(
      `<bang-root languages="ja en">${frame(
        `<bang-list id="l" step="1"><li id="i1">a</li><li id="i2" data-step="3">b</li><bang-list id="n"><li>x</li></bang-list><li id="i3" lang="en">c</li><li id="i4" lang="ja">d</li></bang-list>`,
      )}<bang-path><bang-stop frame="a" steps="4"></bang-stop></bang-path></bang-root>`,
      { query: "mode=export&lang=en" },
    );
    const state = () => opacities(p, ["#i1", "#i2", "#n", "#i3"]);
    await goto(p, 0, 0);
    expect(await state()).toEqual([0, 0, 0, 0]);
    await goto(p, 0, 2);
    expect(await state()).toEqual([1, 0, 1, 0]);
    await goto(p, 0, 3);
    expect(await state()).toEqual([1, 1, 1, 1]);
    await p.evaluate(() => (document.querySelector("bang-root") as any).setLanguage("ja", false));
    await goto(p, 0, 2);
    expect(await opacities(p, ["#i1", "#i2", "#n", "#i4"])).toEqual([1, 0, 1, 0]);
    await goto(p, 0, 3);
    expect(await opacities(p, ["#i1", "#i2", "#n", "#i4"])).toEqual([1, 1, 1, 1]);
    await goto(p, 0, 1);
    expect(await opacities(p, ["#i1", "#i2", "#n", "#i4"])).toEqual([1, 0, 0, 0]);
  });
});

describe("languages", () => {
  it("AC-LIT-9 each language's own data-lit drives the fade and the other language does not add steps", async () => {
    const p = await open(
      `<bang-root languages="ja en">${frame(
        `<bang-text id="ja" lang="ja" data-lit="1">y</bang-text><bang-text id="en" lang="en" data-lit="2">x</bang-text>`,
      )}<bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root>`,
      { query: "mode=export&lang=en" },
    );
    expect((await path(p))[0].steps).toBe(2);
    await goto(p, 0, 0);
    expect(await opacity(p, "#en")).toBe(0.5);
    await goto(p, 0, 2);
    expect(await opacity(p, "#en")).toBe(1);
    await p.evaluate(() => (document.querySelector("bang-root") as any).setLanguage("ja", false));
    expect((await path(p))[0].steps).toBe(1);
    await goto(p, 0, 0);
    expect(await opacity(p, "#ja")).toBe(0.5);
    await goto(p, 0, 1);
    expect(await opacity(p, "#ja")).toBe(1);
  });
});

describe("label frame", () => {
  it("AC-LIT-12 multiplies the camera fade with the faded opacity", async () => {
    const p = await open(
      `<bang-root><bang-frame id="a" label="Name" at="0,0"><bang-text id="f" data-lit="1">x</bang-text><bang-text id="h" data-lit="1" data-step="1">y</bang-text></bang-frame><bang-path><bang-stop frame="a" steps="1"></bang-stop></bang-path></bang-root>`,
    );
    await goto(p, 0, 0);
    const set = (near: number) => p.evaluate((n) => (document.querySelector("#a") as HTMLElement).style.setProperty("--bang-near", String(n)), near);
    await set(1);
    expect(await opacity(p, "#f")).toBeCloseTo(0.5, 2);
    await set(0);
    expect(await opacity(p, "#f")).toBeCloseTo(0.12 * 0.5, 2);
    expect(await opacity(p, "#h")).toBe(0);
  });

  it("AC-LIT-12 the spotlight stays at 0.16 on a faded child, and pending fade items fade in a label frame", async () => {
    const p = await open(
      `<bang-root><bang-frame id="a" label="Name" at="0,0"><bang-text id="f" data-lit="2">x</bang-text><bang-text id="o">o</bang-text>
        <bang-list id="l" step="1" pending="fade"><li id="i1">a</li><li id="i2">b</li></bang-list></bang-frame>
        <bang-path><bang-stop frame="a" focus="o" steps="2"></bang-stop></bang-path></bang-root>`,
    );
    await goto(p, 0, 0);
    expect(await opacity(p, "#f")).toBeCloseTo(0.16, 2);
    expect(await opacity(p, "#l")).toBeCloseTo(0.16, 2);
    expect(await opacity(p, "#i2")).toBe(0.5);
  });
});

describe("skill pattern", () => {
  it("AC-LIT-10 the lit recipe renders without warnings", async () => {
    const patterns = readFileSync(join(repoRoot, "skill/reference/patterns.md"), "utf8");
    const section = patterns.split(/^## /m).find((s) => s.startsWith("段に合わせて濃くする")) ?? "";
    const html = /```html\n([\s\S]*?)```/.exec(section)?.[1] ?? "";
    expect(html).not.toBe("");
    const p = await open(html);
    const r = await ready(p);
    expect(r.warnings).toEqual([]);
  });
});
