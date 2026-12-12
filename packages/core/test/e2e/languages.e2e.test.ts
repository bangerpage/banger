import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, openDeck, serveCore, type CoreServer, type Deck, type OpenOptions } from "./helpers.js";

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

let counter = 0;
async function page(html: string, opts: OpenOptions = {}) {
  const name = `lang-${counter++}`;
  server.virtual.set(
    name,
    `<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body>
<script type="module" src="/dist/index.js"></script>${html}</body></html>`,
  );
  const d = await openDeck(browser, server, `virtual/${name}.html`, opts);
  opened.push(d);
  return d;
}

const navigatorInit = (...langs: string[]) =>
  `Object.defineProperty(navigator, "languages", { get: () => ${JSON.stringify(langs)} });`;

const DECK = `<bang-root languages="ja en">
  <bang-frame id="a" crumb="なぜ" crumb-en="Why" label="地図" label-en="Map">
    <bang-title><span lang="ja" id="tja">日本語</span><span lang="en" id="ten">English</span></bang-title>
    <bang-list step="1" id="list">
      <li lang="ja">いち</li><li lang="en">one</li>
      <li lang="ja">に</li><li lang="en">two</li>
    </bang-list>
    <bang-text lang="fr" id="fr">fr</bang-text>
    <bang-text id="plain">plain</bang-text>
  </bang-frame>
  <bang-frame id="b" at="1,0"><bang-text lang="en" data-step="3">en</bang-text><bang-text lang="ja" data-step="1">ja</bang-text></bang-frame>
  <bang-path>
    <bang-stop frame="a"><bang-notes lang="ja">ノート</bang-notes><bang-notes lang="en">Notes</bang-notes></bang-stop>
    <bang-stop frame="b"><bang-notes>shared</bang-notes><bang-notes lang="ja">only ja</bang-notes></bang-stop>
  </bang-path>
</bang-root>`;

const shown = (p: Page, sel: string) => p.evaluate((s) => document.querySelector(s)!.getClientRects().length > 0, sel);
const lang = (p: Page) =>
  p.evaluate(() => ({
    root: document.querySelector("bang-root")!.getAttribute("lang"),
    html: document.documentElement.lang,
    api: (document.querySelector("bang-root") as any).getLanguage() as string,
  }));
const state = (p: Page) => p.evaluate(() => (document.querySelector("bang-root") as any).getState());
const path = (p: Page) => p.evaluate(() => (document.querySelector("bang-root") as any).getPath());
const pressL = async (p: Page) => {
  await p.keyboard.press("l");
  await p.waitForTimeout(150);
};

describe("languages", () => {
  it("AC-I18N-1 a deck without languages shows every lang element and ignores l", async () => {
    const { page: p } = await page(
      `<bang-root><bang-frame id="a"><bang-text lang="ja" id="ja">ja</bang-text><bang-text lang="en" id="en">en</bang-text></bang-frame>
       <bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root>`,
    );
    expect(await shown(p, "#ja")).toBe(true);
    expect(await shown(p, "#en")).toBe(true);
    expect(await p.evaluate(() => document.getElementById("bang-lang"))).toBeNull();
    expect(await lang(p)).toEqual({ root: null, html: "", api: "" });
    expect(await p.evaluate(() => (document.querySelector("bang-root") as any).getLanguages())).toEqual([]);
    await pressL(p);
    expect(await lang(p)).toEqual({ root: null, html: "", api: "" });
    expect(new URL(p.url()).searchParams.has("lang")).toBe(false);
    await p.keyboard.press("?");
    expect(await p.evaluate(() => document.querySelector("bang-root")!.shadowRoot!.querySelector(".help")!.textContent)).not.toContain("Next language");
  });

  it("AC-I18N-2 hides the other language and sets lang on root and html", async () => {
    const { page: p } = await page(DECK, { query: "lang=en", init: navigatorInit("ja") });
    expect(await shown(p, "#ten")).toBe(true);
    expect(await shown(p, "#tja")).toBe(false);
    expect(await shown(p, "#fr")).toBe(true);
    expect(await shown(p, "#plain")).toBe(true);
    expect(await lang(p)).toEqual({ root: "en", html: "en", api: "en" });
    expect(await p.evaluate(() => (document.querySelector("bang-root") as any).getLanguages())).toEqual(["ja", "en"]);
  });

  it("AC-I18N-2 a lang on bang-frame does not hide the frame", async () => {
    const { page: p } = await page(
      `<bang-root languages="ja en"><bang-frame id="a" lang="ja"><bang-text id="t">x</bang-text></bang-frame>
       <bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root>`,
      { query: "lang=en" },
    );
    expect(await shown(p, "#t")).toBe(true);
    expect(await shown(p, "#a")).toBe(true);
  });

  it("AC-I18N-3 resolves ?lang=, then navigator, then the first; unknown ?lang= warns and keeps the URL", async () => {
    const nav = await page(DECK, { init: navigatorInit("en-GB") });
    expect((await lang(nav.page)).api).toBe("en");
    const query = await page(DECK, { query: "lang=JA", init: navigatorInit("en-GB") });
    expect((await lang(query.page)).api).toBe("ja");
    const unknown = await page(DECK, { query: "lang=de", init: navigatorInit("en-GB") });
    expect((await lang(unknown.page)).api).toBe("en");
    expect(unknown.warnings.some((w) => w.includes('?lang="de"'))).toBe(true);
    expect(new URL(unknown.page.url()).search).toBe("?lang=de");
    const exported = await page(DECK, { query: "mode=export", init: navigatorInit("en-GB") });
    expect((await lang(exported.page)).api).toBe("ja");
    const bad = await page(DECK.replace('languages="ja en"', 'languages="ja en j!"'), { init: navigatorInit("fr") });
    expect(bad.warnings.some((w) => w.includes('"j!"'))).toBe(true);
    expect((await lang(bad.page)).api).toBe("ja");
  });

  it("AC-I18N-4 l cycles languages, keeps the stop and step, and writes ?lang=", async () => {
    const { page: p } = await page(DECK, { query: "x=1&lang=ja", hash: "#stop=0&step=1" });
    const historyLength = await p.evaluate(() => history.length);
    await pressL(p);
    expect((await lang(p)).api).toBe("en");
    expect(await state(p)).toEqual({ stop: 0, step: 1 });
    const url = new URL(p.url());
    expect(url.searchParams.get("lang")).toBe("en");
    expect(url.searchParams.get("x")).toBe("1");
    expect(url.hash).toBe("#stop=0&step=1");
    expect(await p.evaluate(() => history.length)).toBe(historyLength);
    await pressL(p);
    expect((await lang(p)).api).toBe("ja");
    await p.keyboard.press("?");
    expect(await p.evaluate(() => document.querySelector("bang-root")!.shadowRoot!.querySelector(".help")!.textContent)).toContain("Next language");
  });

  it("AC-I18N-4 automatic detection does not write the URL, and one language disables l", async () => {
    const auto = await page(DECK, { init: navigatorInit("en") });
    expect(new URL(auto.page.url()).searchParams.has("lang")).toBe(false);
    const one = await page(DECK.replace('languages="ja en"', 'languages="ja"'));
    await pressL(one.page);
    expect((await lang(one.page)).api).toBe("ja");
    expect(new URL(one.page.url()).searchParams.has("lang")).toBe(false);
    await one.page.keyboard.press("?");
    expect(await one.page.evaluate(() => document.querySelector("bang-root")!.shadowRoot!.querySelector(".help")!.textContent)).not.toContain("Next language");
  });

  it("AC-I18N-5 the presenter window and the audience window switch together", async () => {
    const d = await page(DECK, { query: "lang=ja" });
    const popupPromise = d.context.waitForEvent("page");
    await d.page.keyboard.press("p");
    const popup = await popupPromise;
    await popup.waitForLoadState();
    await popup.waitForFunction(() => !!document.querySelector("bang-root")?.shadowRoot?.querySelector(".presenter"));
    const head = () => popup.evaluate(() => document.querySelector("bang-root")!.shadowRoot!.querySelector(".presenter-head")!.textContent!);
    expect(await head()).toContain("ja");
    // The audience window moves to the pair's channel (named by ?sync=) when it opens the presenter.
    const id = new URL(d.page.url()).searchParams.get("sync");
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    await d.page.evaluate((syncId) => {
      (window as any).__langMessages = [];
      new BroadcastChannel(`bang:${location.origin}${location.pathname}?sync=${syncId}`).addEventListener("message", (e) => {
        if (e.data && e.data.type === "lang") (window as any).__langMessages.push(e.data.lang);
      });
    }, id);
    await pressL(popup);
    await d.page.waitForFunction(() => (document.querySelector("bang-root") as any).getLanguage() === "en");
    expect(new URL(d.page.url()).searchParams.get("lang")).toBe("en");
    expect((await lang(popup)).api).toBe("en");
    expect(await head()).toContain("en");
    // Only the popup's "en" is on the channel: an audience window that echoed it would add a second message.
    expect(await d.page.evaluate(() => (window as any).__langMessages as string[])).toEqual(["en"]);
    await pressL(d.page);
    await popup.waitForFunction(() => (document.querySelector("bang-root") as any).getLanguage() === "ja");
    expect(new URL(popup.url()).searchParams.get("lang")).toBe("ja");
  });

  it("AC-I18N-6 li and data-step are counted per language and switching keeps the stop", async () => {
    const { page: p } = await page(DECK, { query: "lang=en", hash: "#stop=0&step=1" });
    expect((await path(p)).map((s: any) => s.steps)).toEqual([2, 3]);
    const visible = () =>
      p.evaluate(() => [...document.querySelectorAll("#list > li")].filter((li) => li.getClientRects().length > 0 && !li.hasAttribute("data-bang-later")).map((li) => li.textContent));
    expect(await visible()).toEqual(["one"]);
    await pressL(p);
    expect((await path(p)).map((s: any) => s.steps)).toEqual([2, 1]);
    expect(await state(p)).toEqual({ stop: 0, step: 1 });
    expect(await visible()).toEqual(["いち"]);
  });

  it("AC-I18N-6 a chart shown by switching has a size", async () => {
    const { page: p } = await page(
      `<bang-root languages="ja en"><bang-frame id="a"><bang-stack>
        <bang-chart lang="ja" id="cja"><script type="application/json">{"xAxis":{"type":"category","data":["A","B"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[1,2]}]}</script></bang-chart>
        <bang-chart lang="en" id="cen"><script type="application/json">{"xAxis":{"type":"category","data":["A","B"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[1,2]}]}</script></bang-chart></bang-stack></bang-frame>
       <bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root>`,
      { query: "lang=ja" },
    );
    await pressL(p);
    await p.waitForFunction(() => !!document.querySelector("#cen")?.shadowRoot?.querySelector("svg, canvas"));
    await p.waitForTimeout(300);
    const size = await p.evaluate(() => {
      const host = document.querySelector("#cen")!;
      const drawn = host.shadowRoot?.querySelector("svg, canvas");
      if (!drawn) return { w: 0, h: 0 };
      const r = drawn.getBoundingClientRect();
      return { w: r.width, h: r.height };
    });
    expect(size.w).toBeGreaterThan(0);
    expect(size.h).toBeGreaterThan(0);
  });

  it("AC-I18N-7 notes follow the language, with lang-less and first as fallbacks", async () => {
    const { page: p } = await page(DECK, { query: "lang=en" });
    expect((await path(p)).map((s: any) => s.notes)).toEqual(["Notes", "shared"]);
    await pressL(p);
    expect((await path(p)).map((s: any) => s.notes)).toEqual(["ノート", "only ja"]);
  });

  it("AC-I18N-7 the presenter notes switch with the language", async () => {
    const d = await page(DECK, { query: "lang=en" });
    const popupPromise = d.context.waitForEvent("page");
    await d.page.keyboard.press("p");
    const popup = await popupPromise;
    await popup.waitForLoadState();
    await popup.waitForFunction(() => !!document.querySelector("bang-root")?.shadowRoot?.querySelector(".presenter-notes"));
    const notes = () => popup.evaluate(() => document.querySelector("bang-root")!.shadowRoot!.querySelector(".presenter-notes")!.textContent!);
    expect(await notes()).toContain("Notes");
    await pressL(popup);
    await popup.waitForFunction(() => document.querySelector("bang-root")!.shadowRoot!.querySelector(".presenter-notes")!.textContent!.includes("ノート"));
    expect(await notes()).not.toContain("Notes");
  });

  it("AC-I18N-7 notes without a matching language fall back", async () => {
    const plain = await page(`<bang-root><bang-frame id="a"></bang-frame><bang-path><bang-stop frame="a"><bang-notes lang="ja">first</bang-notes><bang-notes lang="en">second</bang-notes></bang-stop></bang-path></bang-root>`);
    expect((await path(plain.page))[0].notes).toBe("first");
  });

  it("AC-I18N-16 other languages' text and notes are not sent to the font loader and their broken images are not failures", async () => {
    const d = await page(
      `<bang-root languages="ja en"><bang-frame id="a"><bang-text lang="ja">ジャ</bang-text><bang-text lang="en">Qwx</bang-text>
        <bang-image lang="ja" src="/pixel.png"></bang-image><bang-image lang="en" src="/missing.png"></bang-image></bang-frame>
       <bang-path><bang-stop frame="a"><bang-notes lang="ja">ノ</bang-notes><bang-notes lang="en">Zzy</bang-notes></bang-stop></bang-path></bang-root>`,
      {
        query: "mode=export&lang=ja",
        init: `window.__loaded = []; if (document.fonts) { const load = document.fonts.load.bind(document.fonts); document.fonts.load = (font, text) => { window.__loaded.push(text ?? ""); return load(font, text); }; }`,
      },
    );
    const report = await d.page.evaluate(() => (document.querySelector("bang-root") as any).ready());
    expect(report.failed).toEqual([]);
    const text = (await d.page.evaluate(() => (window as any).__loaded as string[])).join("");
    expect(text).toContain("ジ");
    expect(text).not.toContain("Q");
    expect(text).not.toContain("ノ");
    expect(text).not.toContain("Z");
  });

  it("AC-I18N-16 a broken image inside bang-free fails only in its own language", async () => {
    const body = `<bang-root languages="ja en"><bang-frame id="a"><bang-free>
      <img lang="ja" src="/pixel.png"><img lang="en" src="/missing.png"></bang-free></bang-frame>
      <bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root>`;
    const ja = await page(body, { query: "mode=export&lang=ja" });
    expect((await ja.page.evaluate(() => (document.querySelector("bang-root") as any).ready())).failed).toEqual([]);
    const en = await page(body, { query: "mode=export&lang=en" });
    const failed = (await en.page.evaluate(() => (document.querySelector("bang-root") as any).ready())).failed;
    expect(failed.length).toBe(1);
    expect(failed[0].tag).toBe("bang-free");
  });

  it("AC-I18N-17 the CSS and the step counter treat the same elements as hidden", async () => {
    const body = `<bang-root languages="ja en">
      <bang-frame id="a">
        <bang-text id="e1" lang="JA" data-step="1">1</bang-text>
        <bang-text id="e2" lang="en" data-step="2">2</bang-text>
        <bang-text id="e3" lang="fr" data-step="3">3</bang-text>
        <bang-stack id="s" lang="ja"><bang-text id="e4" lang="en" data-step="4">4</bang-text><bang-text id="e5" data-step="5">5</bang-text></bang-stack>
        <bang-stack id="s2" lang="en"><bang-text id="e6" data-step="6">6</bang-text></bang-stack>
        <bang-text id="e7" data-step="2">7</bang-text>
        <bang-text id="e8" lang="ja" data-step="8">8</bang-text>
      </bang-frame>
      <bang-frame id="b" lang="ja" at="1,0"><bang-text id="f1" data-step="7">7</bang-text></bang-frame>
      <bang-path><bang-stop frame="a"></bang-stop><bang-stop frame="b"></bang-stop></bang-path></bang-root>`;
    for (const l of ["ja", "en"]) {
      const { page: p } = await page(body, { query: `lang=${l}` });
      const rows = await p.evaluate(() =>
        [...document.querySelectorAll("[data-step]")].map((el) => ({ step: Number(el.getAttribute("data-step")), drawn: el.getClientRects().length > 0 })),
      );
      const steps = (await path(p)).map((st: any) => st.steps as number);
      const maxOf = (sel: string) =>
        p.evaluate((s) => Math.max(...[...document.querySelectorAll(`${s} [data-step]`)].filter((el) => el.getClientRects().length > 0).map((el) => Number(el.getAttribute("data-step")))), sel);
      expect(steps).toEqual([await maxOf("#a"), await maxOf("#b")]);
      // In en the hidden e8 holds the largest data-step, so counting a hidden element would change the result.
      if (l === "en") expect(Math.max(...rows.filter((r) => !r.drawn).map((r) => r.step))).toBeGreaterThan(Math.max(...rows.filter((r) => r.drawn).map((r) => r.step)));
    }
  });

  it("AC-I18N-19 crumb and label follow the language", async () => {
    const { page: p } = await page(DECK, { query: "lang=en" });
    const texts = (id: string) =>
      p.evaluate((i) => {
        const r = document.getElementById(i)!.shadowRoot!;
        return { crumb: r.querySelector(".crumb")?.textContent ?? "", label: r.querySelector(".label")?.textContent ?? "" };
      }, id);
    expect(await texts("a")).toEqual({ crumb: "Why", label: "Map" });
    await pressL(p);
    expect(await texts("a")).toEqual({ crumb: "なぜ", label: "地図" });
    await pressL(p);
    expect(await texts("a")).toEqual({ crumb: "Why", label: "Map" });
  });

  it("AC-I18N-19 a frame without crumb-en and label-en keeps crumb and label in every language", async () => {
    const { page: p } = await page(
      `<bang-root languages="ja en"><bang-frame id="a" crumb="なぜ" label="地図"><bang-text>x</bang-text></bang-frame>
       <bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root>`,
      { query: "lang=en" },
    );
    const texts = () =>
      p.evaluate(() => {
        const r = document.getElementById("a")!.shadowRoot!;
        return { crumb: r.querySelector(".crumb")?.textContent ?? "", label: r.querySelector(".label")?.textContent ?? "" };
      });
    expect(await texts()).toEqual({ crumb: "なぜ", label: "地図" });
  });

  const warnings = (p: Page) =>
    p.evaluate(async () => (await (document.querySelector("bang-root") as any).ready()).warnings as string[]);

  it("AC-I18N-9 translation mistakes are reported once, in the first language's pass", async () => {
    const deck = `<bang-root languages="ja en">
      <bang-frame id="a" lang="en"><bang-title>t</bang-title>
        <bang-list><li lang="ja">1</li><li lang="en">1</li><li lang="ja">2</li></bang-list>
        <bang-text lang="fr">fr</bang-text>
        <bang-columns><bang-text lang="ja">a</bang-text><bang-text lang="en">a</bang-text></bang-columns>
        <bang-text lang="ja">last</bang-text>
      </bang-frame>
      <bang-path><bang-stop frame="a" lang="en"></bang-stop></bang-path>
    </bang-root>`;
    const { page: ja } = await page(deck, { query: "lang=ja" });
    const first = await warnings(ja);
    const has = (needle: string) => first.some((w) => w.includes(needle));
    expect(has("<li> differs by language (ja: 2, en: 1)")).toBe(true);
    expect(has('lang="fr" is not in languages (ja en)')).toBe(true);
    expect(has("<bang-columns> makes a column of every child")).toBe(true);
    expect(has("the title or the last child of this frame carries lang")).toBe(true);
    expect(has("lang is ignored on <bang-frame>")).toBe(true);
    expect(has("lang is ignored on <bang-stop>")).toBe(true);
    const { page: en } = await page(deck, { query: "lang=en" });
    const second = await warnings(en);
    for (const needle of ["differs by language", "lang is ignored", "is not in languages", "makes a column", "carries lang"]) {
      expect(second.some((w) => w.includes(needle)), needle).toBe(false);
    }
  });

  it("AC-I18N-9 a pair of overlays at the end of a frame is not misplaced in either language", async () => {
    const deck = `<bang-root languages="ja en"><bang-frame id="a"><bang-text>x</bang-text>
      <bang-free overlay lang="ja"><div>ja</div></bang-free><bang-free overlay lang="en"><div>en</div></bang-free></bang-frame>
      <bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root>`;
    for (const q of ["lang=ja", "lang=en"]) {
      const { page: p } = await page(deck, { query: q });
      expect((await warnings(p)).filter((w) => w.includes("overlay"))).toEqual([]);
    }
  });

  it("a grouped list puts no group space above its first item in either language", async () => {
    const deck = `<bang-root languages="ja en"><bang-frame id="a"><bang-list id="g">
      <li lang="ja">いち</li><li lang="en">one</li><bang-list><li>x</li></bang-list>
      <li lang="ja">に</li><li lang="en">two</li></bang-list></bang-frame>
      <bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root>`;
    for (const c of ["ja", "en"]) {
      const { page: p } = await page(deck, { query: `lang=${c}` });
      const margins = await p.evaluate((l) =>
        [...document.querySelectorAll(`#g > li[lang="${l}"]`)].map((li) => getComputedStyle(li).marginTop),
      c);
      expect(margins[0]).toBe("0px");
      expect(margins[1]).not.toBe("0px");
    }
  });

  it("AC-I18N-13 warns when focus points into lang content", async () => {
    const deck = (inner: string) => `<bang-root languages="ja en"><bang-frame id="a">${inner}</bang-frame>
      <bang-path><bang-stop frame="a" focus="t"></bang-stop></bang-path></bang-root>`;
    const { page: bad } = await page(deck('<bang-text lang="ja">x</bang-text><bang-text lang="en"><span id="t">y</span></bang-text>'), { query: "lang=ja" });
    expect((await warnings(bad)).some((w) => w.includes('focus="t" points into lang="en" content'))).toBe(true);
    const { page: shownLang } = await page(deck('<bang-text lang="ja"><span id="t">x</span></bang-text><bang-text lang="en">y</bang-text>'), { query: "lang=ja" });
    expect((await warnings(shownLang)).some((w) => w.includes("points into lang"))).toBe(false);
    const { page: ok } = await page(deck('<bang-stack id="t"><bang-text lang="ja">x</bang-text><bang-text lang="en">y</bang-text></bang-stack>'), { query: "lang=ja" });
    expect((await warnings(ok)).some((w) => w.includes("points into lang"))).toBe(false);
  });

  it("AC-PEN-19 a focus stop and a bang-pen find the element of the shown language, and a child frame's same id is not taken", async () => {
    const deck = `<bang-root languages="ja en"><bang-frame id="a">
        <bang-text size="m"><span lang="ja" id="t">あ</span><span lang="en" id="t">a much longer english phrase</span></bang-text>
        <bang-pen target="t" kind="circle"></bang-pen>
        <bang-frame id="c" at="0,0" span="1,1"><bang-text id="inner">x</bang-text></bang-frame>
      </bang-frame>
      <bang-path><bang-stop frame="a" focus="t"></bang-stop></bang-path></bang-root>`;
    const widths: Record<string, number> = {};
    for (const l of ["ja", "en"]) {
      const { page: p } = await page(deck, { query: `lang=${l}&mode=export` });
      const report = await p.evaluate(async () => (await (document.querySelector("bang-root") as any).ready()).warnings as string[]);
      expect(report.filter((w) => w.includes("bang-pen")), l).toEqual([]);
      widths[l] = await p.evaluate(() => (document.querySelector("bang-root") as any).getPath()[0].rect.w as number);
      const pen = await p.evaluate(() => {
        const circle = document.querySelector("bang-pen")!.shadowRoot!.querySelector("path")!.getBoundingClientRect();
        const target = [...document.querySelectorAll("#t")].find((e) => e.getClientRects().length > 0)!.getBoundingClientRect();
        return { cx: circle.left + circle.width / 2, tx: target.left + target.width / 2 };
      });
      expect(Math.abs(pen.cx - pen.tx), l).toBeLessThan(20);
    }
    expect(widths.en).toBeGreaterThan(widths.ja);
    const { page: sw } = await page(deck, { query: "lang=ja&mode=export" });
    await sw.evaluate(async () => await (document.querySelector("bang-root") as any).ready());
    await sw.evaluate((l) => (document.querySelector("bang-root") as any).setLanguage(l, false), "en");
    await sw.waitForTimeout(300);
    const switched = await sw.evaluate(() => {
      const circle = document.querySelector("bang-pen")!.shadowRoot!.querySelector("path")!.getBoundingClientRect();
      const target = [...document.querySelectorAll("#t")].find((e) => e.getClientRects().length > 0)!.getBoundingClientRect();
      const rect = (document.querySelector("bang-root") as any).getPath()[0].rect as { x: number; w: number };
      return { cx: circle.left + circle.width / 2, tx: target.left + target.width / 2, width: rect.w };
    });
    expect(Math.abs(switched.cx - switched.tx)).toBeLessThan(20);
    expect(switched.width).toBeCloseTo(widths.en, 0);
    const { page: into } = await page(
      `<bang-root><bang-frame id="a" span="2,2"><bang-text>x</bang-text><bang-frame id="c" at="0,1" span="1,1"><bang-text id="deep" size="m">deep</bang-text></bang-frame></bang-frame>
      <bang-path><bang-stop frame="a" focus="deep"></bang-stop><bang-stop frame="a"></bang-stop></bang-path></bang-root>`,
      { query: "mode=export" },
    );
    await into.evaluate(async () => await (document.querySelector("bang-root") as any).ready());
    const [focusRect, frameRect] = await into.evaluate(() => (document.querySelector("bang-root") as any).getPath().map((s: any) => s.rect) as { x: number; y: number; w: number; h: number }[]);
    expect(focusRect.w).toBeLessThan(frameRect.w / 2);
    expect(focusRect.x + focusRect.w / 2).toBeLessThan(frameRect.x + frameRect.w / 2);
    expect(focusRect.y + focusRect.h / 2).toBeGreaterThan(frameRect.y + frameRect.h / 2);
    const { page: child } = await page(
      `<bang-root><bang-frame id="a"><bang-text>x</bang-text><bang-pen target="inner"></bang-pen><bang-frame id="c" at="0,0" span="1,1"><bang-text id="inner">y</bang-text></bang-frame></bang-frame>
      <bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root>`,
      { query: "mode=export" },
    );
    expect((await warnings(child)).some((w) => w.includes('target="inner" is inside the child frame'))).toBe(true);
  });

  it("AC-I18N-19 warns about crumb and label without a translation, once, in the first language", async () => {
    const deck = `<bang-root languages="ja en"><bang-frame id="a" crumb="なぜ" label="地図"><bang-text>x</bang-text></bang-frame>
      <bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root>`;
    const { page: ja } = await page(deck, { query: "lang=ja" });
    const first = await warnings(ja);
    expect(first.filter((w) => w.includes("crumb has no crumb-en"))).toHaveLength(1);
    expect(first.filter((w) => w.includes("label has no label-en"))).toHaveLength(1);
    const { page: en } = await page(deck, { query: "lang=en" });
    const second = await warnings(en);
    expect(second.some((w) => w.includes("has no crumb-en"))).toBe(false);
    expect(second.some((w) => w.includes("has no label-en"))).toBe(false);
    const { page: plain } = await page(
      `<bang-root><bang-frame id="a" crumb="なぜ"><bang-text>x</bang-text></bang-frame><bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root>`,
    );
    expect((await warnings(plain)).some((w) => w.includes("crumb"))).toBe(false);
  });
});

describe("patterns.md multilingual recipe", () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
  const section = readFileSync(join(repoRoot, "skill/reference/patterns.md"), "utf8")
    .split(/^## /m)
    .find((s) => s.startsWith("多言語で書く\n")) ?? "";
  const html = (/```html\n([\s\S]*?)\n```/.exec(section)?.[1] ?? "").replace(/src="chart-(ja|en)\.png"/g, 'src="/pixel.png"');

  for (const language of ["ja", "en"]) {
    it(`AC-I18N-14 renders in ${language} without warnings or failures`, async () => {
      expect(html).toContain("<bang-root");
      const { page: p } = await page(html, { query: `mode=export&lang=${language}` });
      const report = await p.evaluate(() => (document.querySelector("bang-root") as any).ready());
      expect(report.warnings).toEqual([]);
      expect(report.failed).toEqual([]);
    });
  }
});
