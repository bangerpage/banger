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
  const name = `pen-${counter++}`;
  server.virtual.set(name, `${HEAD}${body}</body></html>`);
  const d = await openDeck(browser, server, `virtual/${name}.html`, { query: "mode=export", ...opts });
  opened.push(d);
  return d;
}

type Report = { ok: boolean; warnings: string[] };
const goto = (p: Page, stop: number, step: number | "last") =>
  p.evaluate(async ([s, t]) => (document.querySelector("bang-root") as any).goto(s, t), [stop, step] as const);
const ready = (p: Page) => p.evaluate(() => (document.querySelector("bang-root") as any).ready() as Promise<Report>);
const warnings = async (p: Page) => (await ready(p)).warnings;
const deck = (frames: string, stops = '<bang-stop frame="a"></bang-stop>') => `<bang-root>${frames}<bang-path>${stops}</bang-path></bang-root>`;

/** Screen box of the first path of a pen, and of its target. */
const boxes = (p: Page, pen: string, target: string) =>
  p.evaluate(
    ([penSel, targetSel]) => {
      const path = document.querySelector(penSel)!.shadowRoot!.querySelector("path")!;
      const b = path.getBoundingClientRect();
      const t = document.querySelector(targetSel)!.getBoundingClientRect();
      const f = document.querySelector(targetSel)!.closest("bang-frame")!.getBoundingClientRect();
      return {
        pen: { left: b.left, top: b.top, right: b.right, bottom: b.bottom },
        target: { left: t.left, top: t.top, right: t.right, bottom: t.bottom },
        frameWidth: f.width,
      };
    },
    [pen, target],
  );

const center = (b: { left: number; top: number; right: number; bottom: number }) => [(b.left + b.right) / 2, (b.top + b.bottom) / 2];

/** The centre of the text line of an element on screen; a block's own box spans the whole row. */
const lineCenter = (p: Page, sel: string) =>
  p.evaluate((s) => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(s)!);
    const r = range.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  }, sel);

/** The colour on screen at the middle of a pen's circle stroke, read back from a screenshot, with the pen's own computed colour. */
async function strokePixel(p: Page, penSel: string): Promise<{ pixel: number[]; color: number[] }> {
  const at = await p.evaluate((sel) => {
    const host = document.querySelector(sel)!;
    const path = host.shadowRoot!.querySelector("path")!;
    const pt = path.getPointAtLength(path.getTotalLength() / 2);
    const m = path.getScreenCTM()!;
    return { x: pt.x * m.a + pt.y * m.c + m.e, y: pt.x * m.b + pt.y * m.d + m.f, color: getComputedStyle(host).color };
  }, penSel);
  const png = await p.screenshot({ clip: { x: Math.floor(at.x) - 1, y: Math.floor(at.y) - 1, width: 3, height: 3 } });
  const pixel = await p.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    return [...ctx.getImageData(1, 1, 1, 1).data].slice(0, 3);
  }, png.toString("base64"));
  return { pixel, color: at.color.match(/\d+/g)!.slice(0, 3).map(Number) };
}

const near = (a: number[], b: number[], tolerance: number) => a.length === 3 && b.length === 3 && a.every((v, i) => Math.abs(v - b[i]) <= tolerance);

describe("bang-pen", () => {
  it("AC-PEN-1 draws each kind at its target without coordinates", async () => {
    const { page: p } = await open(
      deck(`<bang-frame id="a"><bang-title>T</bang-title>
        <bang-card id="c" style="width:400px"><bang-text>card</bang-text></bang-card>
        <bang-pen id="circle" target="c"></bang-pen>
        <bang-pen id="under" target="c" kind="underline"></bang-pen>
        <bang-pen id="arrow" target="c" kind="arrow"></bang-pen></bang-frame>`),
    );
    await ready(p);
    const circle = await boxes(p, "#circle", "#c");
    expect(circle.pen.left).toBeLessThan(circle.target.left);
    expect(circle.pen.right).toBeGreaterThan(circle.target.right);
    expect(circle.pen.top).toBeLessThan(circle.target.top);
    expect(circle.pen.bottom).toBeGreaterThan(circle.target.bottom);
    const under = await boxes(p, "#under", "#c");
    expect(under.pen.top).toBeGreaterThan(under.target.bottom);
    const arrow = await boxes(p, "#arrow", "#c");
    const outside = arrow.pen.left >= arrow.target.right - 1 || arrow.pen.right <= arrow.target.left + 1 || arrow.pen.top >= arrow.target.bottom - 1 || arrow.pen.bottom <= arrow.target.top + 1;
    expect(outside).toBe(true);
  });

  it("AC-PEN-1 measures a short text by its line and a mark by its word", async () => {
    const { page: p } = await open(
      deck(`<bang-frame id="a"><bang-text id="short" size="m">Short phrase</bang-text>
        <bang-text size="m">Say <mark id="w">this word</mark> out loud</bang-text>
        <bang-pen id="s" target="short"></bang-pen><bang-pen id="sa" target="short" kind="arrow"></bang-pen><bang-pen id="m" target="w"></bang-pen></bang-frame>`),
    );
    await ready(p);
    const m = await p.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector("#short")!);
      const line = range.getBoundingClientRect();
      const word = document.querySelector("#w")!.getBoundingClientRect();
      const pb = (id: string) => document.querySelector(id)!.shadowRoot!.querySelector("path")!.getBoundingClientRect();
      return { line: { w: line.width, right: line.right }, word: { w: word.width }, circle: pb("#s"), arrow: pb("#sa"), mark: pb("#m") };
    });
    expect(m.circle.width).toBeLessThanOrEqual(m.line.w * 2 + 40);
    expect(m.arrow.left).toBeGreaterThanOrEqual(m.line.right - 1);
    expect(m.arrow.left).toBeLessThanOrEqual(m.line.right + 20);
    expect(m.mark.width).toBeLessThan(m.word.w * 2 + 80);
    const bad = await open(deck(`<bang-frame id="a"><bang-text id="x">x</bang-text><bang-pen target="x" kind="x"></bang-pen></bang-frame>`));
    expect((await warnings(bad.page)).some((w) => w.includes('kind="x"'))).toBe(true);
  });

  it("AC-PEN-2 keeps each kind's reference point on its target at frame, region, focus and nested-parent stops", async () => {
    const card = (kind: string) => `<bang-title>T</bang-title><bang-card id="c" style="width:500px"><bang-text>card</bang-text></bang-card><bang-pen id="p" target="c" kind="${kind}"></bang-pen>`;
    const decks: Record<string, (kind: string) => string> = {
      wide: (kind) =>
        deck(`<bang-frame id="a" span="2,1">${card(kind)}</bang-frame>`, `<bang-stop frame="a"></bang-stop><bang-stop frame="a" region="right"></bang-stop><bang-stop frame="a" focus="c"></bang-stop>`),
      parent: (kind) => deck(`<bang-frame id="a" span="2,2">${card(kind)}<bang-frame id="k" at="0,1" span="1,1"><bang-text>k</bang-text></bang-frame></bang-frame>`),
    };
    for (const [name, build] of Object.entries(decks)) {
      for (const kind of ["circle", "underline", "arrow"]) {
        const { page: p } = await open(build(kind), { query: "" });
        const stops = name === "wide" ? [0, 1, 2] : [0];
        for (const stop of stops) {
          await goto(p, stop, 0);
          await ready(p);
          const r = await p.evaluate((k) => {
            const host = document.querySelector("#p")!;
            const pen = host.shadowRoot!.querySelector("path")!.getBoundingClientRect();
            const frame = host.parentElement as HTMLElement;
            const f = frame.getBoundingClientRect();
            const scale = f.width / frame.offsetWidth;
            const t = document.querySelector("#c")!.getBoundingClientRect();
            const cx = (pen.left + pen.right) / 2 - (t.left + t.right) / 2;
            const err =
              k === "circle"
                ? Math.max(Math.abs(cx), Math.abs((pen.top + pen.bottom) / 2 - (t.top + t.bottom) / 2))
                : k === "underline"
                  ? Math.max(Math.abs(cx), Math.abs(pen.bottom - (t.bottom + 4 * scale)))
                  : Math.abs(Math.max(pen.left - t.right, t.left - pen.right, pen.top - t.bottom, t.top - pen.bottom) - 10 * scale);
            return { err, width: f.width };
          }, kind);
          expect(r.err, `${name} ${kind} stop ${stop}`).toBeLessThan(r.width * 0.01);
        }
      }
    }
  });

  it("AC-PEN-3 appears at its step as a drawn stroke and goes back", async () => {
    const { page: p } = await open(
      deck(`<bang-frame id="a"><bang-text id="x">x</bang-text><bang-pen id="p" target="x" data-step="1"></bang-pen></bang-frame>`, '<bang-stop frame="a" steps="1"></bang-stop>'),
    );
    const state = () =>
      p.evaluate(() => {
        const host = document.querySelector("#p")!;
        return { opacity: Number(getComputedStyle(host).opacity), offset: Number.parseFloat(getComputedStyle(host.shadowRoot!.querySelector("path")!).strokeDashoffset) };
      });
    await goto(p, 0, 0);
    expect(await state()).toEqual({ opacity: 0, offset: 1 });
    await goto(p, 0, 1);
    expect(await state()).toEqual({ opacity: 1, offset: 0 });
    await goto(p, 0, 0);
    expect((await state()).opacity).toBe(0);
  });

  it("AC-PEN-4 draws the same shape in two separate pages", async () => {
    const html = deck(`<bang-frame id="a"><bang-text id="x">x</bang-text><bang-pen id="p" target="x"></bang-pen></bang-frame>`);
    const d = async () => {
      const { page: p } = await open(html);
      await ready(p);
      return p.evaluate(() => document.querySelector("#p")!.shadowRoot!.querySelector("path")!.getAttribute("d"));
    };
    const first = await d();
    expect(first).toBeTruthy();
    expect(await d()).toBe(first);
  });

  it("AC-PEN-5 takes the colour of text of the same tone", async () => {
    for (const tone of ["default", "accent", "inverse"]) {
      const { page: p } = await open(
        deck(`<bang-frame id="a" tone="${tone}"><bang-text id="x">x</bang-text><bang-pen id="p" target="x" tone="default"></bang-pen></bang-frame>`),
      );
      const colors = await p.evaluate(() => [getComputedStyle(document.querySelector("#p")!).color, getComputedStyle(document.querySelector("#x")!).color]);
      expect(colors[0], tone).toBe(colors[1]);
    }
  });

  it("AC-PEN-6 warns about a misplaced, aimless, missing, child-frame or early mark and about nothing else", async () => {
    const wrongParent = await open(deck(`<bang-frame id="a"><bang-text id="x">x</bang-text><bang-stack><bang-pen target="x"></bang-pen></bang-stack></bang-frame>`));
    expect((await warnings(wrongParent.page)).some((w) => w.includes("must be a direct child of a bang-frame"))).toBe(true);
    const noTarget = await open(deck(`<bang-frame id="a"><bang-text>x</bang-text><bang-pen></bang-pen></bang-frame>`));
    expect((await warnings(noTarget.page)).some((w) => w.includes('needs target="..."'))).toBe(true);
    const missing = await open(deck(`<bang-frame id="a"><bang-text>x</bang-text><bang-pen target="nope"></bang-pen></bang-frame>`));
    expect((await warnings(missing.page)).some((w) => w.includes('target="nope" does not match any element in frame "a"'))).toBe(true);
    const child = await open(deck(`<bang-frame id="a"><bang-pen target="in"></bang-pen><bang-frame id="c" at="0,0" span="1,1"><bang-text id="in">x</bang-text></bang-frame></bang-frame>`));
    expect((await warnings(child.page)).some((w) => w.includes('target="in" is inside the child frame "c"'))).toBe(true);
    const early = await open(deck(`<bang-frame id="a"><bang-text id="x" data-step="2">x</bang-text><bang-pen target="x" data-step="1"></bang-pen></bang-frame>`, '<bang-stop frame="a" steps="2"></bang-stop>'));
    expect((await warnings(early.page)).some((w) => w.includes('the mark appears at step 1 but target="x" appears at step 2'))).toBe(true);

    const list = (pending: string) =>
      deck(`<bang-frame id="a"><bang-list step="1" ${pending}><li>a</li><li id="two">b</li></bang-list><bang-pen target="two"></bang-pen></bang-frame>`, '<bang-stop frame="a" steps="2"></bang-stop>');
    const fade = await open(list('pending="fade"'));
    expect((await warnings(fade.page)).filter((w) => w.includes("bang-pen"))).toEqual([]);
    const hide = await open(list(""));
    expect((await warnings(hide.page)).some((w) => w.includes("the mark appears at step 0"))).toBe(true);

    const fine = await open(deck(`<bang-frame id="a"><bang-text id="x" data-step="1">x</bang-text><bang-pen target="x" data-step="2"></bang-pen></bang-frame>`, '<bang-stop frame="a" steps="2"></bang-stop>'));
    expect(await warnings(fine.page)).toEqual([]);
  });

  it("AC-PEN-7 takes no room and does not move the title pin", async () => {
    const tops = async (where: string[]) => {
      const pen = (w: string) => (where.includes(w) ? '<bang-pen target="x"></bang-pen>' : "");
      const { page: p } = await open(
        deck(`<bang-frame id="a">${pen("first")}<bang-title id="t">T</bang-title>${pen("mid")}<bang-text id="x">body</bang-text>${pen("last")}${where.includes("last") ? '<bang-pen target="x" kind="arrow"></bang-pen>' : ""}</bang-frame>`),
      );
      await ready(p);
      return p.evaluate(() => ["#t", "#x"].map((s) => Math.round(document.querySelector(s)!.getBoundingClientRect().top)));
    };
    const none = await tops([]);
    for (const where of [["last"], ["first"], ["mid"], ["first", "mid", "last"]]) expect(await tops(where), where.join()).toEqual(none);

    const parentTops = async (pens: boolean) => {
      const pen = (k: string) => (pens ? `<bang-pen target="t" kind="${k}"></bang-pen>` : "");
      const d = await open(
        deck(`<bang-frame id="a" span="2,2">${pen("circle")}<bang-title id="t">Whole</bang-title>${pen("underline")}<bang-frame id="c1" at="0,1" span="1,1"><bang-text>1</bang-text></bang-frame></bang-frame>`),
      );
      const report = await ready(d.page);
      const top = await d.page.evaluate(() => Math.round(document.querySelector("#t")!.getBoundingClientRect().top));
      return { top, warnings: report.warnings };
    };
    const withPens = await parentTops(true);
    expect(withPens.warnings).toEqual([]);
    expect(withPens.top).toBe((await parentTops(false)).top);

    const tr = (lead: string) =>
      `<bang-root languages="ja en"><bang-frame id="a">${lead}<bang-title lang="ja">日本語</bang-title><bang-title lang="en">English</bang-title><bang-text id="x">x</bang-text></bang-frame><bang-path><bang-stop frame="a"></bang-stop></bang-path></bang-root>`;
    for (const lead of ["", '<bang-pen target="x"></bang-pen>']) {
      const d = await open(tr(lead), { query: "mode=export&lang=ja" });
      expect((await warnings(d.page)).some((w) => w.includes("the title or the last child of this frame carries lang")), lead).toBe(true);
    }

    for (const order of ['<bang-pen target="x"></bang-pen><bang-free overlay><div>o</div></bang-free>', '<bang-free overlay><div>o</div></bang-free><bang-pen target="x"></bang-pen>']) {
      const mixed = await open(deck(`<bang-frame id="a"><bang-text id="x">x</bang-text>${order}</bang-frame>`));
      expect(await warnings(mixed.page), order).toEqual([]);
    }
  });

  it("AC-PEN-8 hides a mark of another language and points at the shown language's element", async () => {
    const html = deck(`<bang-frame id="a"><bang-text id="x" lang="ja" size="m">日本語</bang-text><bang-text id="x" lang="en" size="m">English text</bang-text>
      <bang-pen id="pj" target="x" lang="ja"></bang-pen><bang-pen id="pe" target="x" lang="en"></bang-pen></bang-frame>`).replace("<bang-root>", '<bang-root languages="ja en">');
    const read = (p: Page, shownPen: string) =>
      p.evaluate((sel) => {
        const pen = document.querySelector(sel)!;
        const path = pen.shadowRoot!.querySelector("path")!.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents([...document.querySelectorAll("#x")].find((e) => e.getClientRects().length > 0)!);
        const target = range.getBoundingClientRect();
        return {
          shown: pen.getClientRects().length > 0,
          visiblePens: [...document.querySelectorAll("bang-pen")].filter((e) => e.getClientRects().length > 0).length,
          cx: path.left + path.width / 2 - (target.left + target.width / 2),
          cy: path.top + path.height / 2 - (target.top + target.height / 2),
        };
      }, shownPen);
    for (const l of ["ja", "en"]) {
      const { page: p } = await open(html, { query: `mode=export&lang=${l}` });
      await ready(p);
      const r = await read(p, l === "ja" ? "#pj" : "#pe");
      expect(r.shown, l).toBe(true);
      expect(r.visiblePens, l).toBe(1);
      expect(Math.abs(r.cx), l).toBeLessThan(20);
      expect(Math.abs(r.cy), l).toBeLessThan(20);
    }
    const { page: p } = await open(html, { query: "mode=export&lang=ja" });
    await ready(p);
    for (const [l, pen] of [["en", "#pe"], ["ja", "#pj"]] as const) {
      await p.evaluate((lang) => (document.querySelector("bang-root") as any).setLanguage(lang, false), l);
      await p.waitForTimeout(200);
      const r = await read(p, pen);
      expect(r.shown, `switched to ${l}`).toBe(true);
      expect(r.visiblePens, `switched to ${l}`).toBe(1);
      expect(Math.abs(r.cx), `switched to ${l}`).toBeLessThan(20);
      expect(Math.abs(r.cy), `switched to ${l}`).toBeLessThan(20);
    }
  });

  it("AC-PEN-10 stays strong on the focus path and fades off it", async () => {
    const { page: p } = await open(
      deck(
        `<bang-frame id="a"><bang-stack id="s"><bang-text id="in">in</bang-text></bang-stack><bang-text id="other">other</bang-text>
          <bang-pen id="p-in" target="in"></bang-pen><bang-pen id="p-out" target="s"></bang-pen><bang-pen id="p-off" target="other"></bang-pen></bang-frame>`,
        '<bang-stop frame="a" focus="in"></bang-stop><bang-stop frame="a"></bang-stop><bang-stop frame="a" focus="s"></bang-stop>',
      ),
    );
    const o = (id: string) => p.evaluate((i) => Number(getComputedStyle(document.querySelector(i)!).opacity), id);
    await goto(p, 0, 0);
    expect(await o("#p-in")).toBe(1);
    expect(await o("#p-out")).toBe(1);
    expect(await o("#p-off")).toBeCloseTo(0.16, 2);
    await goto(p, 1, 0);
    expect(await p.evaluate(() => document.querySelector("#p-off")!.hasAttribute("data-bang-dim"))).toBe(false);
    expect(await o("#p-off")).toBe(1);
    await goto(p, 2, 0);
    expect(await o("#p-in")).toBe(1);
    expect(await o("#p-out")).toBe(1);
    expect(await o("#p-off")).toBeCloseTo(0.16, 2);
  });

  it("AC-PEN-13 a focus stop keeps aiming at the centre of its target", async () => {
    const { page: p } = await open(
      deck(
        `<bang-frame id="a" span="2,1"><bang-text id="x" size="m">target</bang-text></bang-frame>`,
        '<bang-stop frame="a" focus="x"></bang-stop><bang-stop frame="a"></bang-stop>',
      ),
      { query: "" },
    );
    await goto(p, 0, 0);
    await ready(p);
    const r = await p.evaluate(() => {
      const path = (document.querySelector("bang-root") as any).getPath() as { rect: { x: number; y: number; w: number; h: number } }[];
      const frame = path[1].rect;
      const f = document.querySelector("bang-frame")!.getBoundingClientRect();
      const t = document.querySelector("#x")!.getBoundingClientRect();
      const scale = f.width / frame.w;
      return {
        focus: [path[0].rect.x + path[0].rect.w / 2, path[0].rect.y + path[0].rect.h / 2],
        target: [frame.x + (t.left + t.width / 2 - f.left) / scale, frame.y + (t.top + t.height / 2 - f.top) / scale],
      };
    });
    expect(Math.abs(r.focus[0] - r.target[0])).toBeLessThan(1);
    expect(Math.abs(r.focus[1] - r.target[1])).toBeLessThan(1);
  });

  it("AC-PEN-15 draws nothing for a wrong mark and raises no error", async () => {
    const d = await open(
      deck(`<bang-frame id="a"><bang-text>x</bang-text><bang-pen id="m"></bang-pen><bang-pen id="n" target="nope"></bang-pen><bang-stack><bang-pen id="s" target="x"></bang-pen></bang-stack></bang-frame>`),
    );
    await ready(d.page);
    const drawn = await d.page.evaluate(() => ["#m", "#n", "#s"].map((s) => document.querySelector(s)!.shadowRoot!.querySelectorAll("path").length));
    expect(drawn).toEqual([0, 0, 0]);
    expect(d.errors).toEqual([]);
  });

  it("AC-PEN-16 leaves a title-only parent frame's title margin alone", async () => {
    const parent = (extra: string) =>
      deck(
        `<bang-frame id="a" span="2,2">${extra.includes("front") ? '<bang-pen target="t"></bang-pen>' : ""}<bang-title id="t">Whole</bang-title>${extra.includes("back") ? '<bang-pen target="t"></bang-pen>' : ""}<bang-frame id="c1" at="0,1" span="1,1"><bang-text>1</bang-text></bang-frame><bang-frame id="c2" at="1,1" span="1,1"><bang-text>2</bang-text></bang-frame></bang-frame>`,
      );
    const measure = async (extra: string) => {
      const { page: p } = await open(parent(extra), { query: "mode=export" });
      await ready(p);
      return p.evaluate(() => {
        const t = document.querySelector("#t")!;
        return { margin: getComputedStyle(t).marginBottom, top: Math.round(t.getBoundingClientRect().top - document.querySelector("#a")!.getBoundingClientRect().top) };
      });
    };
    const base = await measure("");
    expect(base.top).toBe(43);
    expect(base.margin).not.toBe("0px");
    expect(await measure("front")).toEqual(base);
    expect(await measure("back")).toEqual(base);
  });

  it("AC-PEN-17 draws a mark in front of an opaque card, before or after it, and under the label and fog", async () => {
    const WHITE = [255, 255, 255];
    const cardHtml = (attrs: string) =>
      `<bang-card id="c" ${attrs} style="width:1200px;height:500px;background:#ffffff"><bang-text id="in" size="m">inside</bang-text></bang-card>`;
    const pen = '<bang-pen id="p" target="in"></bang-pen>';
    const variants: Record<string, { frame: string; card: string; stops: string; target?: string }> = {
      plain: { frame: "", card: "", stops: '<bang-stop frame="a"></bang-stop>' },
      lit: { frame: "", card: 'data-lit="1"', stops: '<bang-stop frame="a" steps="1"></bang-stop>' },
      label: { frame: 'label="Lbl"', card: "", stops: '<bang-stop frame="a"></bang-stop>' },
    };
    for (const [name, v] of Object.entries(variants)) {
      for (const order of ["pen-first", "pen-last"]) {
        const inner = order === "pen-first" ? `${pen}${cardHtml(v.card)}` : `${cardHtml(v.card)}${pen}`;
        const { page: p } = await open(deck(`<bang-frame id="a" ${v.frame}>${inner}</bang-frame>`, v.stops));
        await goto(p, 0, 0);
        await ready(p);
        const r = await strokePixel(p, "#p");
        expect(near(r.color, WHITE, 60), `${name} ${order}: stroke colour must differ from the card`).toBe(false);
        expect(near(r.pixel, r.color, 24), `${name} ${order}: ${r.pixel} vs ${r.color}`).toBe(true);
      }
    }
    // A dimmed card (focus elsewhere) makes a stacking context; the focused element lies over the card and carries the mark.
    const dim = await open(
      deck(
        `<bang-frame id="a">${cardHtml("")}<bang-text id="f" size="m" style="margin-top:-300px;position:relative">focus</bang-text><bang-pen id="p" target="f"></bang-pen></bang-frame>`,
        '<bang-stop frame="a" focus="f"></bang-stop>',
      ),
    );
    await goto(dim.page, 0, 0);
    await ready(dim.page);
    expect(await dim.page.evaluate(() => document.querySelector("#c")!.hasAttribute("data-bang-dim"))).toBe(true);
    const d = await strokePixel(dim.page, "#p");
    expect(near(d.pixel, d.color, 24), `dim: ${d.pixel} vs ${d.color}`).toBe(true);

    const z = await open(deck(`<bang-frame id="a" label="Lbl"><bang-text id="in">x</bang-text>${pen}</bang-frame>`));
    await goto(z.page, 0, 0);
    expect(
      await z.page.evaluate(() => {
        const frame = document.querySelector("bang-frame")!;
        frame.setAttribute("data-bang-fog", "");
        return [document.querySelector("#p")!, frame.shadowRoot!.querySelector(".label")!, frame.shadowRoot!.querySelector(".fog")!].map((e) => getComputedStyle(e).zIndex);
      }),
    ).toEqual(["1", "2", "3"]);
  });

  it("AC-PEN-18 does not measure or observe again once settled", async () => {
    const d = await open(
      deck(`<bang-frame id="a"><bang-title>T</bang-title><bang-stack><bang-text id="x">x</bang-text><bang-text id="y">y</bang-text></bang-stack><bang-pen id="p" target="x"></bang-pen></bang-frame>`),
      {
        init: `window.__ro = { observe: 0, unobserve: 0, disconnect: 0 };
          for (const k of ["observe", "unobserve", "disconnect"]) { const o = ResizeObserver.prototype[k]; ResizeObserver.prototype[k] = function (...a) { window.__ro[k]++; return o.apply(this, a); }; }`,
      },
    );
    const p = d.page;
    await ready(p);
    await p.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const pen = document.querySelector("#p") as any;
          (window as any).__measures = 0;
          const original = pen.measure.bind(pen);
          pen.measure = () => {
            (window as any).__measures++;
            original();
          };
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    const read = () => p.evaluate(() => ({ ...(window as any).__ro, measures: (window as any).__measures as number }));
    const before = await read();
    await p.waitForTimeout(500);
    expect(await read()).toEqual(before);
    await p.evaluate(() => {
      const pen = document.querySelector("#p") as any;
      pen.measure();
      pen.measure();
    });
    const twice = await read();
    expect(twice.observe).toBe(before.observe);
    expect(twice.unobserve).toBe(before.unobserve);
    await p.evaluate(() => document.querySelector("#p")!.setAttribute("target", "y"));
    await p.waitForTimeout(100);
    const after = await read();
    expect(after.observe).toBe(before.observe + 1);
    expect(after.unobserve).toBe(before.unobserve + 1);
    expect(after.disconnect).toBe(before.disconnect);
  });

  describe("AC-PEN-11", () => {
    const aligned = async (p: Page, label: string) => {
      const b = await boxes(p, "#p", "#x");
      const [px, py] = center(b.pen);
      const [tx, ty] = await lineCenter(p, "#x");
      expect(Math.abs(px - tx), label).toBeLessThan(b.frameWidth * 0.01);
      expect(Math.abs(py - ty), label).toBeLessThan(b.frameWidth * 0.01);
    };
    const slow = (pattern: string, ms: number) => async (page: Page) => {
      await page.route(pattern, async (route) => {
        await new Promise((r) => setTimeout(r, ms));
        await route.continue();
      });
    };

    it("lands on the final layout when ready() returns after a late font", async () => {
      const d = await open(deck(`<bang-frame id="a"><bang-title>Title</bang-title><bang-text id="x" size="m">target</bang-text><bang-pen id="p" target="x"></bang-pen></bang-frame>`), {
        routes: async (page) => {
          await page.route("https://fonts.googleapis.com/**", async (route) => {
            await new Promise((r) => setTimeout(r, 1500));
            await route.fulfill({ status: 200, contentType: "text/css", body: "#x { margin-top: 120px; }" });
          });
        },
      });
      const top0 = await d.page.evaluate(() => document.querySelector("#x")!.getBoundingClientRect().top);
      await ready(d.page);
      expect(await d.page.evaluate(() => document.querySelector("#x")!.getBoundingClientRect().top)).not.toBe(top0);
      await aligned(d.page, "after ready()");
    });

    it("follows a resize of the frame", async () => {
      const { page: p } = await open(deck(`<bang-frame id="a"><bang-text id="x" size="m">target</bang-text><bang-pen id="p" target="x"></bang-pen></bang-frame>`), { query: "" });
      await ready(p);
      await aligned(p, "before");
      const x0 = await p.evaluate(() => document.querySelector("#x")!.getBoundingClientRect().left);
      await p.setViewportSize({ width: 1100, height: 800 });
      await p.waitForTimeout(400);
      expect(await p.evaluate(() => document.querySelector("#x")!.getBoundingClientRect().left)).not.toBe(x0);
      await aligned(p, "after resize");
    });

    it("follows a target pushed down by a light DOM image that loads late, and ignores a late bang-image", async () => {
      const d = await open(
        deck(`<bang-frame id="a"><img id="img" src="/pixel.png?late" style="width:400px;height:auto" alt=""><bang-text id="x">target</bang-text><bang-pen id="p" target="x"></bang-pen></bang-frame>`),
        { query: "", routes: slow("**/pixel.png?late", 600) },
      );
      const p = d.page;
      const top0 = await p.evaluate(() => document.querySelector("#x")!.getBoundingClientRect().top);
      await p.waitForTimeout(1500);
      expect(await p.evaluate(() => document.querySelector("#x")!.getBoundingClientRect().top)).toBeGreaterThan(top0 + 50);
      await aligned(p, "after the image");

      const bi = await open(
        deck(`<bang-frame id="a"><bang-text id="x">target</bang-text><bang-image id="bi" src="/pixel.png?late2"></bang-image><bang-pen id="p" target="x"></bang-pen></bang-frame>`),
        { query: "", routes: slow("**/pixel.png?late2", 3000) },
      );
      await bi.page.evaluate(() => document.fonts.ready);
      await bi.page.waitForTimeout(400);
      const d0 = await bi.page.evaluate(() => document.querySelector("#p")!.shadowRoot!.querySelector("path")!.getAttribute("d"));
      const t0 = await bi.page.evaluate(() => document.querySelector("#x")!.getBoundingClientRect().top);
      await bi.page.waitForTimeout(3500);
      expect(await bi.page.evaluate(() => (document.querySelector("#bi") as HTMLElement).shadowRoot?.querySelector("img")?.complete ?? true)).toBe(true);
      expect(await bi.page.evaluate(() => document.querySelector("#x")!.getBoundingClientRect().top)).toBe(t0);
      expect(await bi.page.evaluate(() => document.querySelector("#p")!.shadowRoot!.querySelector("path")!.getAttribute("d"))).toBe(d0);
    });
  });
});
