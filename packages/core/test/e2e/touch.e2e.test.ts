import type { Browser, Frame, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, openDeck, serveCore, type CoreServer, type Deck } from "./helpers.js";

let browser: Browser;
let server: CoreServer;
const opened: Deck[] = [];
const contexts: { close(): Promise<void> }[] = [];

beforeAll(async () => {
  server = await serveCore();
  browser = await launch();
});

afterAll(async () => {
  await Promise.all(opened.map((d) => d.context.close()));
  await Promise.all(contexts.map((c) => c.close()));
  await browser.close();
  await server.close();
});

const CANCEL_PROBE = `window.__cancels = 0; window.addEventListener("pointercancel", () => window.__cancels++, true);`;

async function open(fixture: string, opts: Parameters<typeof openDeck>[3] = {}) {
  const deck = await openDeck(browser, server, fixture, opts);
  opened.push(deck);
  return deck;
}

const SMALL = `<!doctype html><meta charset="utf-8"><title>t</title><script type="module" src="/dist/index.js"></script>
<bang-root theme="light">
  <bang-frame id="a" at="0,0">
    <a id="link" href="#x">link</a>
    <button id="btn">button</button>
    <bang-chart id="chart"><script type="application/json">{"xAxis":{"type":"category","data":["a"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[1]}]}</script></bang-chart>
    <bang-text id="text">Body</bang-text>
  </bang-frame>
  <bang-frame id="b" at="1,0"><bang-text>Second</bang-text></bang-frame>
  <bang-frame id="c" at="2,0"><bang-text>Third</bang-text></bang-frame>
  <bang-path>
    <bang-stop frame="a"></bang-stop>
    <bang-stop frame="b"></bang-stop>
    <bang-stop frame="c"></bang-stop>
  </bang-path>
</bang-root>`;

async function openSmall(name: string, opts: Parameters<typeof openDeck>[3] = {}) {
  server.virtual.set(name, SMALL);
  return open(`virtual/${name}.html`, opts);
}

const state = (page: Page | Frame) =>
  page.evaluate(() => (document.querySelector("bang-root") as any).getState() as { stop: number; step: number });
const touchAction = (page: Page | Frame) =>
  page.evaluate(() => getComputedStyle(document.querySelector("bang-root")!).touchAction);

async function cdpSwipe(page: Page, points: [number, number][]): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const [first, ...rest] = points;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: first[0], y: first[1] }] });
  for (const [x, y] of rest) {
    await page.waitForTimeout(16);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

interface Gesture {
  target?: string;
  pointerType?: "touch" | "mouse" | "pen";
  pointerId?: number;
  isPrimary?: boolean;
  from: [number, number];
  to?: [number, number];
  ms?: number;
}

async function syntheticGesture(page: Page, o: Gesture): Promise<void> {
  await page.evaluate(
    async ({ target, pointerType = "touch", pointerId = 7, isPrimary = true, from, to = from, ms = 0 }) => {
      const el: EventTarget = target ? document.querySelector(target)! : window;
      const fire = (type: string, [x, y]: [number, number]) =>
        el.dispatchEvent(
          new PointerEvent(type, { pointerId, isPrimary, pointerType, clientX: x, clientY: y, bubbles: true, composed: true }),
        );
      fire("pointerdown", from);
      if (ms) await new Promise((r) => setTimeout(r, ms));
      fire("pointerup", to);
    },
    o,
  );
}

async function openEmbedded() {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, hasTouch: true });
  contexts.push(context);
  await context.addInitScript(`window.__ups = 0; window.addEventListener("pointerup", () => window.__ups++, true);`);
  const page = await context.newPage();
  server.virtual.set(
    "embedded",
    `<!doctype html><body style="margin:0"><iframe src="/deck.html" style="border:0;width:1280px;height:720px;display:block"></iframe></body>`,
  );
  await page.goto(`${server.origin}/virtual/embedded.html`, { waitUntil: "commit" });
  await page.waitForFunction(
    () => {
      const frame = document.querySelector("iframe")!.contentDocument;
      const root = frame?.querySelector("bang-root") as unknown as { getPath?: () => unknown[] } | null;
      return !!root?.getPath;
    },
    undefined,
    { polling: 20 },
  );
  await page.waitForTimeout(50);
  const frame = page.frames().find((f) => f !== page.mainFrame())!;
  return { page, frame };
}

describe("touch navigation", () => {
  it("a real touch swipe that starts vertically is not cancelled by the browser", async () => {
    const { page } = await open("deck.html", { touch: true, init: CANCEL_PROBE });
    await cdpSwipe(page, [
      [1000, 400],
      [1000, 415],
      [1005, 430],
      [900, 435],
      [800, 440],
      [700, 445],
    ]);
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => (window as any).__cancels)).toBe(0);
    expect(await state(page)).toEqual({ stop: 1, step: 0 });
    await cdpSwipe(page, [
      [500, 400],
      [500, 415],
      [505, 430],
      [600, 435],
      [700, 440],
      [810, 445],
    ]);
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => (window as any).__cancels)).toBe(0);
    expect(await state(page)).toEqual({ stop: 0, step: 0 });
  });

  it("a second pointer cancels the swipe in progress", async () => {
    const { page } = await open("deck.html");
    const gesture = (second: boolean) =>
      page.evaluate((second) => {
        const at = (type: string, id: number, primary: boolean, x: number) =>
          window.dispatchEvent(new PointerEvent(type, { pointerId: id, isPrimary: primary, pointerType: "touch", clientX: x, clientY: 500, bubbles: true }));
        at("pointerdown", 7, true, 900);
        if (second) at("pointerdown", 8, false, 1200);
        at("pointerup", 7, true, 750);
      }, second);
    await gesture(true);
    expect(await state(page)).toEqual({ stop: 0, step: 0 });
    await gesture(false);
    expect(await state(page)).toEqual({ stop: 1, step: 0 });
  });

  it("the host's touch-action is pinch-zoom at the top level and pan-y pinch-zoom for the presenter and an embedded deck", async () => {
    const live = await open("deck.html");
    expect(await touchAction(live.page)).toBe("pinch-zoom");
    const presenter = await open("deck.html", { query: "mode=presenter" });
    expect(await touchAction(presenter.page)).toBe("pan-y pinch-zoom");
    const { frame } = await openEmbedded();
    expect(await touchAction(frame)).toBe("pan-y pinch-zoom");
  });

  it("a tap on the right quarter goes next, the left quarter goes back, the middle does nothing", async () => {
    const { page } = await open("deck.html", { touch: true });
    await page.touchscreen.tap(1800, 540);
    await page.waitForTimeout(300);
    expect(await state(page)).toEqual({ stop: 1, step: 0 });
    await page.touchscreen.tap(960, 540);
    await page.waitForTimeout(300);
    expect(await state(page)).toEqual({ stop: 1, step: 0 });
    await page.touchscreen.tap(100, 540);
    await page.waitForTimeout(300);
    expect(await state(page)).toEqual({ stop: 0, step: 0 });
  });

  it("one tap moves one stop, or one step at a stop that has steps", async () => {
    const { page } = await open("deck.html", { touch: true });
    await page.touchscreen.tap(1800, 540);
    await page.waitForTimeout(300);
    expect(await state(page)).toEqual({ stop: 1, step: 0 });
    await page.touchscreen.tap(1800, 540);
    await page.waitForTimeout(300);
    expect(await state(page)).toEqual({ stop: 1, step: 1 });
  });

  it("a tap on a link, button or chart does not move; the same tap on other content does", async () => {
    const { page } = await openSmall("touch-exempt");
    const right: [number, number] = [1800, 540];
    for (const target of ["#link", "#btn", "#chart"]) {
      await syntheticGesture(page, { target, from: right });
      await page.waitForTimeout(100);
      expect(await state(page), target).toEqual({ stop: 0, step: 0 });
    }
    await syntheticGesture(page, { target: "#text", from: right });
    await page.waitForTimeout(100);
    expect(await state(page)).toEqual({ stop: 1, step: 0 });
  });

  it("a long move, a long press, the overview, the presenter window and the mouse do not tap; the pen does", async () => {
    const right: [number, number] = [1800, 540];
    const settle = (page: Page) => page.waitForTimeout(100);
    const control = async (page: Page, g: Gesture = { from: right }) => {
      await syntheticGesture(page, g);
      await settle(page);
      expect(await state(page)).toEqual({ stop: 1, step: 0 });
    };
    const ignored = async (page: Page, g: Gesture) => {
      await syntheticGesture(page, g);
      await settle(page);
      expect(await state(page)).toEqual({ stop: 1, step: 0 });
    };

    const move = (await open("deck.html")).page;
    await control(move, { from: right, to: [1808, 540] });
    await ignored(move, { from: right, to: [1825, 540] });

    const press = (await open("deck.html")).page;
    await control(press);
    await ignored(press, { from: right, ms: 600 });

    const mouse = (await open("deck.html")).page;
    await control(mouse);
    await ignored(mouse, { from: right, pointerType: "mouse" });

    const pen = (await open("deck.html")).page;
    await control(pen);
    await syntheticGesture(pen, { from: right, pointerType: "pen" });
    await settle(pen);
    expect(await state(pen)).toEqual({ stop: 1, step: 1 });

    const overview = (await open("deck.html")).page;
    await control(overview);
    await overview.keyboard.press("o");
    await overview.waitForTimeout(600);
    await ignored(overview, { from: right });

    const live = (await open("deck.html")).page;
    await control(live);
    const presenter = (await open("deck.html", { query: "mode=presenter" })).page;
    await syntheticGesture(presenter, { from: right });
    await settle(presenter);
    expect(await state(presenter)).toEqual({ stop: 0, step: 0 });
  });

  it("a deck embedded in an iframe leaves the tap to the embedding page", async () => {
    const { page, frame } = await openEmbedded();
    await page.touchscreen.tap(1100, 300);
    await page.waitForTimeout(300);
    expect(await frame.evaluate(() => (window as any).__ups)).toBe(1);
    expect(await state(frame)).toEqual({ stop: 0, step: 0 });
  });
});
