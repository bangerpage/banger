import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, openDeckIn, serveCore, type CoreServer } from "./helpers.js";

let browser: Browser;
let server: CoreServer;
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

const DECK = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><script type="module" src="/dist/index.js"></script></head><body>
<bang-root theme="light" languages="en ja">
  <bang-frame id="a" at="0,0"><bang-text lang="en">A</bang-text><bang-text lang="ja">あ</bang-text></bang-frame>
  <bang-frame id="b" at="1,0"><bang-text>B</bang-text></bang-frame>
  <bang-frame id="c" at="2,0"><bang-text>C</bang-text></bang-frame>
  <bang-path><bang-stop frame="a"></bang-stop><bang-stop frame="b"></bang-stop><bang-stop frame="c"></bang-stop></bang-path>
</bang-root></body></html>`;
const FIXTURE = "virtual/sync-deck.html";

async function newContext(): Promise<BrowserContext> {
  server.virtual.set("sync-deck", DECK);
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  contexts.push(context);
  return context;
}

const stateOf = (p: Page) => p.evaluate(() => (document.querySelector("bang-root") as any).getState() as { stop: number; step: number });
const stopOf = async (p: Page) => (await stateOf(p)).stop;
const langOf = (p: Page) => p.evaluate(() => (document.querySelector("bang-root") as any).getLanguage() as string);
const syncOf = (p: Page) => new URL(p.url()).searchParams.get("sync");
const settle = (p: Page) => p.waitForTimeout(400);

const contextPages = (context: BrowserContext): number => context.pages().length;

async function openPresenterOf(context: BrowserContext, page: Page): Promise<Page> {
  const popupPromise = context.waitForEvent("page");
  await page.keyboard.press("p");
  const popup = await popupPromise;
  await popup.waitForLoadState();
  await popup.waitForFunction(() => !!document.querySelector("bang-root")?.shadowRoot?.querySelector(".presenter"));
  return popup;
}

describe("sync groups", () => {
  it("AC-SYNC-1 two pairs in one browser move independently, in position and in language", async () => {
    const context = await newContext();
    const a = await openDeckIn(context, server, FIXTURE);
    const popupA = await openPresenterOf(context, a);
    const b = await openDeckIn(context, server, FIXTURE);
    const popupB = await openPresenterOf(context, b);
    expect(syncOf(a)).not.toBe(syncOf(b));

    await a.bringToFront();
    await a.keyboard.press("ArrowRight");
    await popupA.waitForFunction(() => (document.querySelector("bang-root") as any).getState().stop === 1);
    await settle(a);
    expect([await stopOf(a), await stopOf(popupA), await stopOf(b), await stopOf(popupB)]).toEqual([1, 1, 0, 0]);

    await a.keyboard.press("l");
    await popupA.waitForFunction(() => (document.querySelector("bang-root") as any).getLanguage() === "ja");
    await settle(a);
    expect([await langOf(a), await langOf(popupA), await langOf(b), await langOf(popupB)]).toEqual(["ja", "ja", "en", "en"]);
  });

  it("AC-SYNC-2 p puts the same id in both addresses; the id survives a reload and joins another tab", async () => {
    const context = await newContext();
    const a = await openDeckIn(context, server, FIXTURE);
    const popup = await openPresenterOf(context, a);
    const id = syncOf(a);
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(syncOf(popup)).toBe(id);
    expect(new URL(popup.url()).searchParams.get("mode")).toBe("presenter");

    const tab = await openDeckIn(context, server, FIXTURE, { query: `sync=${id}` });
    await a.keyboard.press("ArrowRight");
    await tab.waitForFunction(() => (document.querySelector("bang-root") as any).getState().stop === 1);

    await a.reload({ waitUntil: "commit" });
    await a.waitForFunction(() => !!(document.querySelector("bang-root") as any)?.getPath);
    await a.waitForTimeout(300);
    expect(syncOf(a)).toBe(id);
    expect(await stopOf(a)).toBe(1);
    await a.keyboard.press("ArrowRight");
    await popup.waitForFunction(() => (document.querySelector("bang-root") as any).getState().stop === 2);
  });

  it("AC-SYNC-3 windows without a sync id still follow each other", async () => {
    const context = await newContext();
    const a = await openDeckIn(context, server, FIXTURE);
    const b = await openDeckIn(context, server, FIXTURE);
    await a.bringToFront();
    await a.keyboard.press("ArrowRight");
    await b.waitForFunction(() => (document.querySelector("bang-root") as any).getState().stop === 1);
    expect(syncOf(a)).toBeNull();
  });

  it("AC-SYNC-4 two pairs keep their own presenter window, and a second p reuses it", async () => {
    const context = await newContext();
    const a = await openDeckIn(context, server, FIXTURE);
    await openPresenterOf(context, a);
    const b = await openDeckIn(context, server, FIXTURE);
    await openPresenterOf(context, b);
    expect(contextPages(context)).toBe(4);
    await a.bringToFront();
    await a.keyboard.press("p");
    await b.bringToFront();
    await b.keyboard.press("p");
    await settle(a);
    expect(contextPages(context)).toBe(4);
  });

  it("AC-SYNC-5 the presenter's Next moves only its pair; help and overview stay in their window", async () => {
    const context = await newContext();
    const a = await openDeckIn(context, server, FIXTURE);
    const popupA = await openPresenterOf(context, a);
    const b = await openDeckIn(context, server, FIXTURE);
    const popupB = await openPresenterOf(context, b);
    await popupA.evaluate(() => {
      document.querySelector("bang-root")!.shadowRoot!.querySelector<HTMLButtonElement>(".presenter-next")!.click();
    });
    await a.waitForFunction(() => (document.querySelector("bang-root") as any).getState().stop === 1);
    await settle(a);
    expect([await stopOf(b), await stopOf(popupB)]).toEqual([0, 0]);

    await a.bringToFront();
    await a.keyboard.press("?");
    await a.keyboard.press("Escape");
    await a.keyboard.press("o");
    await settle(a);
    const shadowInfo = (p: Page) =>
      p.evaluate(() => ({ help: !!document.querySelector("bang-root")!.shadowRoot!.querySelector(".help-panel"), overview: !!(document.querySelector("bang-root") as any).inOverview }));
    expect(await shadowInfo(popupA)).toEqual({ help: false, overview: false });
    expect(await shadowInfo(b)).toEqual({ help: false, overview: false });
  });

  it("AC-SYNC-6 a presenter window that cannot open leaves the address alone", async () => {
    const context = await newContext();
    const a = await openDeckIn(context, server, FIXTURE, { init: "window.open = () => null;" });
    await a.keyboard.press("p");
    await a.waitForTimeout(200);
    expect(syncOf(a)).toBeNull();
    expect(await a.evaluate(() => document.querySelector("bang-root")!.shadowRoot!.querySelector(".status")!.textContent)).toContain(
      "Presenter view could not be opened",
    );
  });

  it("AC-SYNC-7 export opens no channel, with or without a sync id", async () => {
    const context = await newContext();
    const init = `window.__channels = 0; const Native = window.BroadcastChannel; window.BroadcastChannel = class extends Native { constructor(...a) { super(...a); window.__channels++; } };`;
    const plain = await openDeckIn(context, server, FIXTURE, { query: "mode=export", init });
    const synced = await openDeckIn(context, server, FIXTURE, { query: "mode=export&sync=abc", init });
    expect(await plain.evaluate(() => (window as any).__channels)).toBe(0);
    expect(await synced.evaluate(() => (window as any).__channels)).toBe(0);
  });

  it("AC-SYNC-8 inside an embedding frame, p keeps the old name and address", async () => {
    const context = await newContext();
    server.virtual.set("sync-embed", `<!doctype html><body style="margin:0"><iframe src="/${FIXTURE}" style="border:0;width:1280px;height:720px"></iframe></body>`);
    const page = await context.newPage();
    await page.goto(`${server.origin}/virtual/sync-embed.html`, { waitUntil: "commit" });
    await page.waitForFunction(() => !!(document.querySelector("iframe")!.contentDocument?.querySelector("bang-root") as any)?.getPath, undefined, { polling: 20 });
    const frame = page.frames().find((f) => f !== page.mainFrame())!;
    const before = frame.url();
    await frame.evaluate(() => {
      (window as any).__open = [];
      window.open = ((...args: unknown[]) => {
        (window as any).__open.push(args);
        return { closed: false } as Window;
      }) as typeof window.open;
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "p", bubbles: true }));
    });
    const calls = await frame.evaluate(() => (window as any).__open as [string, string][]);
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0][0]);
    expect(url.searchParams.get("mode")).toBe("presenter");
    expect(url.searchParams.has("sync")).toBe(false);
    expect(calls[0][1]).toBe("bang-presenter");
    expect(frame.url()).toBe(before);
  });

  it("AC-SYNC-9 a malformed sync value is ignored, and the window follows the windows without one", async () => {
    const context = await newContext();
    const plain = await openDeckIn(context, server, FIXTURE);
    for (const bad of ["a%20b", "a%2Fb", "a".repeat(65)]) {
      const odd = await openDeckIn(context, server, FIXTURE, { query: `sync=${bad}` });
      await plain.bringToFront();
      await plain.keyboard.press("ArrowRight");
      await odd.waitForFunction(() => (document.querySelector("bang-root") as any).getState().stop === 1);
      await plain.keyboard.press("ArrowLeft");
      await odd.waitForFunction(() => (document.querySelector("bang-root") as any).getState().stop === 0);
    }
  });
});
