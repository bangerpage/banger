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
async function open(body: string, opts: OpenOptions = {}) {
  const name = `fullscan-small-${counter++}`;
  server.virtual.set(
    name,
    `<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body>
<script type="module" src="/dist/index.js"></script>${body}</body></html>`,
  );
  const d = await openDeck(browser, server, `virtual/${name}.html`, opts);
  opened.push(d);
  return d;
}

const root = (inner: string, attrs = "") => `<bang-root motion="none" ${attrs}>${inner}</bang-root>`;
const stateOf = (p: Page) => p.evaluate(() => (document.querySelector("bang-root") as any).getState());
const ready = (p: Page) => p.evaluate(async () => (await (document.querySelector("bang-root") as any).ready()).warnings as string[]);

/** Two frames with one stop each, the first holding `content`. */
const twoStops = (content: string) =>
  root(`<bang-frame id="a">${content}</bang-frame><bang-frame id="b" at="1,0"><bang-text>b</bang-text></bang-frame>
<bang-path><bang-stop frame="a"></bang-stop><bang-stop frame="b"></bang-stop></bang-path>`);

async function press(p: Page, key: string) {
  await p.keyboard.press(key);
  await p.waitForTimeout(100);
}

describe("the stage never scrolls", () => {
  it("stays in place after a fragment link and after focus moves off screen", async () => {
    const frames = ["b", "c", "d", "e"].map((id, i) => `<bang-frame id="${id}" at="${i + 1},0"><bang-text>${id}</bang-text></bang-frame>`).join("");
    const { page } = await open(
      root(`<bang-frame id="a"><bang-free><div><a id="link" href="#d">to d</a>
<button id="far" style="position: absolute; right: 0; bottom: 0">far</button></div></bang-free></bang-frame>${frames}
<bang-path><bang-stop frame="a" region="0,0,0.5,0.5"></bang-stop><bang-stop frame="b"></bang-stop></bang-path>`),
    );
    const scrolls = () =>
      page.evaluate(() => {
        const shadow = document.querySelector("bang-root")!.shadowRoot!;
        return [".stage", ".clip"].flatMap((s) => [shadow.querySelector(s)!.scrollLeft, shadow.querySelector(s)!.scrollTop]);
      });
    await page.evaluate(() => (document.getElementById("link") as HTMLElement).click());
    await page.waitForTimeout(200);
    expect(await scrolls()).toEqual([0, 0, 0, 0]);
    await page.evaluate(() => document.getElementById("far")!.focus());
    await page.waitForTimeout(100);
    expect(await scrolls()).toEqual([0, 0, 0, 0]);
    await page.evaluate(() => (document.querySelector("bang-root") as any).next());
    const box = await page.evaluate(() => {
      const r = document.getElementById("b")!.getBoundingClientRect();
      return [Math.round(r.left), Math.round(r.top)];
    });
    expect(box).toEqual([0, 0]);
  });
});

describe("elements that are not shown yet", () => {
  it("stay invisible in export mode whatever opacity the deck or show asks for", async () => {
    const { page } = await open(
      root(`<bang-frame id="a"><bang-free><style>.note { opacity: .7 }</style><div><p class="note" data-step="1">answer</p></div></bang-free>
<bang-text id="near" show="near" data-step="1">near</bang-text></bang-frame>
<bang-path><bang-stop frame="a"></bang-stop></bang-path>`),
      { query: "mode=export" },
    );
    await page.evaluate(() => (document.querySelector("bang-root") as any).goto(0, 0));
    await page.waitForTimeout(500);
    const opacity = await page.evaluate(() => [".note", "#near"].map((s) => getComputedStyle(document.querySelector(s)!).opacity));
    expect(opacity).toEqual(["0", "0"]);
  });
});

describe("data-step that is not an integer", () => {
  it("rounds the stop's steps up so the next stop stays reachable, and warns once", async () => {
    const d = await open(twoStops(`<bang-text data-step="1">one</bang-text><bang-text data-step="1.5">two</bang-text>`));
    expect(await d.page.evaluate(() => (document.querySelector("bang-root") as any).getPath()[0].steps)).toBe(2);
    for (let i = 0; i < 3; i++) await press(d.page, "ArrowRight");
    expect(await stateOf(d.page)).toMatchObject({ stop: 1, step: 0 });
    const warnings = await ready(d.page);
    expect(warnings.filter((w) => w.includes('data-step="1.5"'))).toEqual(['<bang-text data-step="1.5"> is not an integer from 0 to 999']);
  });
});

describe("lang on a child frame", () => {
  it("is ignored, so the frame shows in every language", async () => {
    const { page } = await open(
      root(
        `<bang-frame id="p"><bang-frame id="c" lang="en"><bang-text>child</bang-text></bang-frame></bang-frame>
<bang-path><bang-stop frame="c"></bang-stop></bang-path>`,
        'languages="ja en"',
      ),
      { query: "lang=ja" },
    );
    expect(await page.evaluate(() => document.getElementById("c")!.getClientRects().length)).toBeGreaterThan(0);
  });
});

describe("web fonts that arrive late", () => {
  it("aim the camera again in a deck with one language", async () => {
    const { page } = await open(
      root(`<bang-frame id="a"><bang-free><div><div id="spacer" style="height: 0"></div><div id="card" style="width: 300px; height: 200px">card</div></div></bang-free></bang-frame>
<bang-path><bang-stop frame="a" focus="card"></bang-stop></bang-path>`),
    );
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);
    const transform = () => page.evaluate(() => (document.querySelector("bang-root")!.shadowRoot!.querySelector(".canvas") as HTMLElement).style.transform);
    const before = await transform();
    // Move the focused box the way a font swap would, then announce the fonts.
    await page.evaluate(() => {
      document.getElementById("spacer")!.style.height = "300px";
      document.fonts.dispatchEvent(new Event("loadingdone"));
    });
    await page.waitForTimeout(100);
    expect(await transform()).not.toBe(before);
  });
});

describe("keys", () => {
  it("Space advances from a focused link and Enter is left to the link", async () => {
    const { page } = await open(twoStops(`<bang-text><a id="link" href="#a">link</a></bang-text>`));
    await page.evaluate(() => document.getElementById("link")!.focus());
    await press(page, "Enter");
    expect(await stateOf(page)).toMatchObject({ stop: 0 });
    await page.evaluate(() => document.getElementById("link")!.focus());
    await press(page, "Space");
    expect(await stateOf(page)).toMatchObject({ stop: 1 });
  });

  it("leaves Space and Enter to a focused video or audio with controls", async () => {
    const { page } = await open(twoStops(`<bang-free><div><video id="v" controls></video><audio id="s" controls></audio></div></bang-free>`));
    await page.evaluate(() => {
      window.addEventListener("keydown", (e) => ((window as any).prevented ||= e.defaultPrevented));
    });
    for (const id of ["v", "s"]) {
      await page.evaluate((i) => document.getElementById(i)!.focus(), id);
      await press(page, "Space");
      await press(page, "Enter");
    }
    expect(await stateOf(page)).toMatchObject({ stop: 0 });
    expect(await page.evaluate(() => (window as any).prevented)).toBe(false);
  });

  it("does not repeat a toggle while its key is held, and still repeats a move", async () => {
    const { page } = await open(twoStops(""));
    const overview = () => page.evaluate(() => document.querySelector("bang-root")!.hasAttribute("data-bang-overview"));
    const send = async (key: string, repeat: boolean) => {
      await page.evaluate(([k, r]) => window.dispatchEvent(new KeyboardEvent("keydown", { key: k as string, repeat: r as boolean, cancelable: true })), [key, repeat]);
      await page.waitForTimeout(100);
    };
    await send("o", false);
    await send("o", true);
    expect(await overview()).toBe(true);
    await send("o", false);
    await send("ArrowRight", true);
    expect(await stateOf(page)).toMatchObject({ stop: 1 });
  });

  it("works with Caps Lock on", async () => {
    const { page } = await open(twoStops(""));
    await press(page, "O");
    expect(await page.evaluate(() => document.querySelector("bang-root")!.hasAttribute("data-bang-overview"))).toBe(true);
  });

  it("does nothing for f where there is no fullscreen API", async () => {
    const d = await open(twoStops(""));
    await d.page.evaluate(() => {
      Object.defineProperty(document.documentElement, "requestFullscreen", { value: undefined });
    });
    await press(d.page, "f");
    expect(d.errors).toEqual([]);
  });
});

describe("replaceState that throws", () => {
  it("still announces the move and the language", async () => {
    const d = await open(twoStops(""), { query: "lang=ja" });
    const multi = await open(
      root(`<bang-frame id="a"></bang-frame><bang-path><bang-stop frame="a"></bang-stop></bang-path>`, 'languages="ja en"'),
      { query: "lang=ja" },
    );
    for (const { page } of [d, multi]) {
      await page.evaluate(() => {
        (window as any).changes = 0;
        document.addEventListener("bang:statechange", () => (window as any).changes++);
        history.replaceState = () => {
          throw new DOMException("too many calls", "SecurityError");
        };
      });
    }
    await press(d.page, "ArrowRight");
    expect(await d.page.evaluate(() => (window as any).changes)).toBe(1);
    await press(multi.page, "l");
    expect(await multi.page.evaluate(() => document.querySelector("bang-root")!.getAttribute("lang"))).toBe("en");
    expect([...d.errors, ...multi.errors]).toEqual([]);
  });
});

describe("a roadmap band", () => {
  it("is read out once", async () => {
    const { page } = await open(
      root(`<bang-frame id="a"><bang-roadmap id="r" from="2027-01" to="2027-12"><bang-lane label="Lane"><bang-plan from="2027-01" to="2027-06" label="Alpha"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-path><bang-stop frame="a"></bang-stop></bang-path>`),
    );
    await ready(page);
    const tree = await page.locator("#r").ariaSnapshot();
    expect(tree).toContain("Alpha, 2027-01 – 2027-06");
    expect(tree.split("Alpha")).toHaveLength(2);
  });
});
