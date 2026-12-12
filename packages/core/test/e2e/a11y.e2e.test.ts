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

async function openVirtual(html: string, opts: OpenOptions = {}): Promise<Deck> {
  const name = `a11y-${counter++}`;
  server.virtual.set(name, `${HEAD}${html}</body></html>`);
  const d = await openDeck(browser, server, `virtual/${name}.html`, opts);
  opened.push(d);
  return d;
}

const STEP_DECK = (rootAttrs = "") => `<bang-root theme="light" ${rootAttrs}>
  <bang-frame id="a" at="0,0">
    <a id="top" href="#top">top link</a>
    <bang-text data-step="1"><a id="s1" href="#s1">step link</a></bang-text>
    <bang-list id="later" step="1"><li><a id="l1" href="#l1">later one</a></li><li><a id="l2" href="#l2">later two</a></li></bang-list>
    <bang-list id="ahead" step="1" pending="fade"><li><a id="f1" href="#f1">ahead one</a></li></bang-list>
    <bang-text data-lit="2"><a id="lit" href="#lit">lit link</a></bang-text>
  </bang-frame>
  <bang-frame id="b" at="1,0"><bang-text>Second</bang-text></bang-frame>
  <bang-path><bang-stop frame="a"></bang-stop><bang-stop frame="b"></bang-stop></bang-path>
</bang-root>`;

const state = (p: Page) => p.evaluate(() => (document.querySelector("bang-root") as any).getState() as { stop: number; step: number });
const goto = (p: Page, stop: number, step: number) =>
  p.evaluate(async ([s, t]) => (document.querySelector("bang-root") as any).goto(s, t), [stop, step] as const);
const visibility = (p: Page, sel: string) => p.evaluate((s) => getComputedStyle(document.querySelector(s)!).visibility, sel);
const activeId = (p: Page) => p.evaluate(() => (document.activeElement === document.body ? "body" : (document.activeElement?.id ?? "")));
const inOverview = (p: Page) => p.evaluate(() => !!(document.querySelector("bang-root") as any).inOverview);
const helpPanel = (p: Page) => p.evaluate(() => !!document.querySelector("bang-root")!.shadowRoot!.querySelector(".help-panel"));
const panelFocused = (p: Page) =>
  p.evaluate(() => document.querySelector("bang-root")!.shadowRoot!.activeElement?.classList.contains("help-panel") ?? false);
const frameInert = (p: Page, id: string) => p.evaluate((i) => (document.getElementById(i) as HTMLElement).inert, id);

/** Whether Tab ever lands on `id` within `presses` presses from the top of the page. */
async function tabReaches(p: Page, id: string, presses = 8): Promise<boolean> {
  await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let i = 0; i < presses; i++) {
    await p.keyboard.press("Tab");
    if ((await activeId(p)) === id) return true;
  }
  return false;
}

describe("not-yet-shown elements", () => {
  it("AC-A11Y-1 a hidden step's link is not reachable by Tab until the step shows", async () => {
    const { page } = await openVirtual(STEP_DECK());
    expect(await tabReaches(page, "s1")).toBe(false);
    await goto(page, 0, 1);
    await page.waitForTimeout(400);
    expect(await tabReaches(page, "s1")).toBe(true);
  });

  it("AC-A11Y-2 a hidden step's link is not in the accessibility tree until the step shows", async () => {
    const { page } = await openVirtual(STEP_DECK());
    expect(await page.getByRole("link", { name: "step link" }).count()).toBe(0);
    await goto(page, 0, 1);
    await page.waitForTimeout(400);
    expect(await page.getByRole("link", { name: "step link" }).count()).toBe(1);
  });

  it("AC-A11Y-3 hiding a step drops focus after the fade, and the link takes no click", async () => {
    const { page } = await openVirtual(STEP_DECK());
    await goto(page, 0, 1);
    await page.waitForTimeout(400);
    await page.focus("#s1");
    await page.evaluate(() => {
      (window as any).__clicks = 0;
      document.getElementById("s1")!.addEventListener("click", (e) => {
        e.preventDefault();
        (window as any).__clicks++;
      });
    });
    await goto(page, 0, 0);
    await page.waitForTimeout(500);
    expect(await activeId(page)).toBe("body");
    const box = await page.evaluate(() => {
      const r = document.getElementById("s1")!.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await page.mouse.click(box.x, box.y);
    expect(await page.evaluate(() => (window as any).__clicks)).toBe(0);
  });

  it("AC-A11Y-4 a held-back list item drops out; a faint item and a dimmed element stay operable", async () => {
    const { page } = await openVirtual(STEP_DECK());
    expect(await page.getByRole("link", { name: "later one" }).count()).toBe(0);
    expect(await tabReaches(page, "l1", 10)).toBe(false);
    expect(await page.getByRole("link", { name: "ahead one" }).count()).toBe(1);
    expect(await page.getByRole("link", { name: "lit link" }).count()).toBe(1);
    expect(await tabReaches(page, "f1", 10)).toBe(true);
    expect(await tabReaches(page, "lit", 10)).toBe(true);
  });

  it("AC-A11Y-5 visibility follows the fade: visible while fading out, hidden only at the end", async () => {
    const { page } = await openVirtual(STEP_DECK());
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForTimeout(500);
    const rectBefore = await page.evaluate(() => JSON.stringify(document.getElementById("s1")!.getBoundingClientRect()));
    await goto(page, 0, 1);
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    expect(await visibility(page, "#s1")).toBe("visible");
    expect(await page.evaluate(() => JSON.stringify(document.getElementById("s1")!.getBoundingClientRect()))).toBe(rectBefore);
    await page.waitForTimeout(400);
    const samples = await page.evaluate(async () => {
      const el = document.getElementById("s1")!.parentElement!;
      const out: { v: string; o: number }[] = [];
      const done = (window as any).document.querySelector("bang-root").goto(0, 0);
      const end = performance.now() + 700;
      while (performance.now() < end) {
        const cs = getComputedStyle(el);
        out.push({ v: cs.visibility, o: Number(cs.opacity) });
        await new Promise((r) => requestAnimationFrame(r));
      }
      await done;
      return out;
    });
    expect(samples.some((s) => s.v === "visible" && s.o < 1)).toBe(true);
    expect(samples.every((s) => s.v !== "hidden" || s.o < 0.05)).toBe(true);
    expect(samples[samples.length - 1]).toEqual({ v: "hidden", o: 0 });
    expect(await page.evaluate(() => JSON.stringify(document.getElementById("s1")!.getBoundingClientRect()))).toBe(rectBefore);
  });

  it("AC-A11Y-5 with motion off or reduced, a hidden step is hidden at once", async () => {
    for (const d of [await openVirtual(STEP_DECK('motion="none"')), await openVirtual(STEP_DECK(), { reducedMotion: "reduce" })]) {
      await goto(d.page, 0, 1);
      await d.page.waitForTimeout(100);
      expect(await visibility(d.page, "#s1")).toBe("visible");
      await goto(d.page, 0, 0);
      expect(await visibility(d.page, "#s1")).toBe("hidden");
    }
  });

  it("AC-A11Y-6 export leaves hidden elements visible (and transparent)", async () => {
    const { page } = await openVirtual(STEP_DECK(), { query: "mode=export" });
    expect(await visibility(page, "#s1")).toBe("visible");
    expect(await page.evaluate(() => getComputedStyle(document.getElementById("s1")!.parentElement!).opacity)).toBe("0");
    expect(await visibility(page, "#l1")).toBe("visible");
  });
});

const INERT_DECK = `<bang-root theme="light">
  <bang-frame id="a" at="0,0"><bang-text>A</bang-text><bang-text id="stepinert" data-step="1" inert>step</bang-text></bang-frame>
  <bang-frame id="b" at="1,0" inert><bang-text>B</bang-text></bang-frame>
  <bang-frame id="c" at="2,0"><bang-text>C</bang-text></bang-frame>
  <bang-path><bang-stop frame="a" steps="1"></bang-stop><bang-stop frame="b"></bang-stop><bang-stop frame="c"></bang-stop></bang-path>
</bang-root>`;

describe("author inert", () => {
  it("AC-A11Y-7 an inert the author wrote on a frame stays while it is shown", async () => {
    const { page } = await openVirtual(INERT_DECK);
    await goto(page, 1, 0);
    await page.waitForTimeout(100);
    expect(await frameInert(page, "b")).toBe(true);
    await goto(page, 2, 0);
    await goto(page, 1, 0);
    expect(await frameInert(page, "b")).toBe(true);
    await page.keyboard.press("o");
    await page.waitForTimeout(100);
    expect(await frameInert(page, "b")).toBe(true);
    await page.keyboard.press("o");
    await page.waitForTimeout(100);
    await page.keyboard.press("?");
    await page.waitForTimeout(100);
    expect(await frameInert(page, "b")).toBe(true);
    await page.keyboard.press("?");
    expect(await frameInert(page, "b")).toBe(true);
  });

  it("AC-A11Y-8 frames without inert follow the family rule; step inert and late frames keep theirs", async () => {
    const { page } = await openVirtual(INERT_DECK);
    expect(await frameInert(page, "a")).toBe(false);
    expect(await frameInert(page, "c")).toBe(true);
    await goto(page, 2, 0);
    await page.waitForTimeout(100);
    expect(await frameInert(page, "c")).toBe(false);
    expect(await frameInert(page, "a")).toBe(true);
    await goto(page, 0, 0);
    expect(await page.evaluate(() => document.getElementById("stepinert")!.hasAttribute("inert"))).toBe(true);
    await goto(page, 0, 1);
    expect(await page.evaluate(() => document.getElementById("stepinert")!.hasAttribute("inert"))).toBe(true);
    await page.evaluate(() => {
      const root = document.querySelector("bang-root")!;
      const late = document.createElement("bang-frame");
      late.id = "late";
      late.setAttribute("at", "3,0");
      late.setAttribute("inert", "");
      late.innerHTML = "<bang-text>Late</bang-text>";
      root.insertBefore(late, root.querySelector("bang-path"));
      const stop = document.createElement("bang-stop");
      stop.setAttribute("frame", "late");
      root.querySelector("bang-path")!.append(stop);
    });
    await page.waitForFunction(() => (document.querySelector("bang-root") as any).getPath().length === 4);
    await goto(page, 3, 0);
    await page.waitForTimeout(100);
    expect(await frameInert(page, "late")).toBe(true);
  });

  it("AC-A11Y-9 export writes no inert", async () => {
    const { page } = await openVirtual(INERT_DECK, { query: "mode=export" });
    const inerts = await page.evaluate(() => [...document.querySelectorAll("bang-frame")].map((f) => [f.id, f.hasAttribute("inert")]));
    expect(inerts).toEqual([["a", false], ["b", true], ["c", false]]);
  });
});

const HELP_DECK = `<bang-root theme="light" languages="en ja">
  <bang-frame id="a" at="0,0"><a id="top" href="#top">top link</a><bang-text lang="en" data-step="1">English</bang-text><bang-text lang="ja" data-step="1">日本語</bang-text></bang-frame>
  <bang-frame id="b" at="1,0"><bang-text>B</bang-text></bang-frame>
  <bang-frame id="c" at="2,0"><bang-text>C</bang-text></bang-frame>
  <bang-path><bang-stop frame="a" steps="1"></bang-stop><bang-stop frame="b"></bang-stop><bang-stop frame="c"></bang-stop></bang-path>
</bang-root>`;

type Gesture = { pointerType?: "touch" | "mouse"; from: [number, number]; to?: [number, number]; ms?: number };

async function syntheticGesture(page: Page, o: Gesture): Promise<void> {
  await page.evaluate(
    async ({ pointerType = "touch", from, to = from, ms = 0 }) => {
      const fire = (type: string, [x, y]: [number, number]) =>
        window.dispatchEvent(new PointerEvent(type, { pointerId: 7, isPrimary: true, pointerType, clientX: x, clientY: y, bubbles: true, composed: true }));
      fire("pointerdown", from);
      if (ms) await new Promise((r) => setTimeout(r, ms));
      fire("pointerup", to);
    },
    o,
  );
}

async function openHelpDeck(opts: OpenOptions = {}) {
  const d = await openVirtual(HELP_DECK, { query: "lang=en", ...opts });
  return d;
}

describe("shortcut help", () => {
  it("AC-A11Y-10 opening the help moves focus to a modal dialog titled by its heading", async () => {
    const { page } = await openHelpDeck();
    await page.keyboard.press("?");
    await page.waitForFunction(() => !!document.querySelector("bang-root")!.shadowRoot!.querySelector(".help-panel"));
    expect(await panelFocused(page)).toBe(true);
    const info = await page.evaluate(() => {
      const panel = document.querySelector("bang-root")!.shadowRoot!.querySelector(".help-panel")!;
      const title = document.querySelector("bang-root")!.shadowRoot!.getElementById(panel.getAttribute("aria-labelledby")!);
      return { role: panel.getAttribute("role"), modal: panel.getAttribute("aria-modal"), title: title?.textContent };
    });
    expect(info).toEqual({ role: "dialog", modal: "true", title: "Keyboard shortcuts" });
  });

  it("AC-A11Y-11 Tab and Shift+Tab stay on the panel", async () => {
    const { page } = await openHelpDeck();
    await page.keyboard.press("?");
    await page.waitForTimeout(100);
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Tab");
      expect(await panelFocused(page)).toBe(true);
    }
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Shift+Tab");
      expect(await panelFocused(page)).toBe(true);
    }
  });

  it("AC-A11Y-12 other keys do nothing while the help is open, and work again after it closes", async () => {
    const { page, context } = await openHelpDeck();
    await goto(page, 1, 0);
    await page.keyboard.press("?");
    await page.waitForTimeout(100);
    const snapshot = async () => ({
      state: await state(page),
      overview: await inOverview(page),
      lang: await page.evaluate(() => (document.querySelector("bang-root") as any).getLanguage()),
      pages: context.pages().length,
      help: await helpPanel(page),
    });
    const before = await snapshot();
    for (const key of ["ArrowRight", "ArrowLeft", "Space", "PageDown", "PageUp", "Enter", "Backspace", "Home", "End", "o", "m", "l", "p", "f"]) {
      await page.keyboard.press(key);
      await page.waitForTimeout(30);
    }
    await page.waitForTimeout(200);
    expect(await snapshot()).toEqual(before);
    await page.keyboard.press("?");
    await page.waitForTimeout(100);
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(300);
    expect(await state(page)).toEqual({ stop: 2, step: 0 });
  });

  it("AC-A11Y-14 closing returns focus to the element that had it, by Esc, ? or a click on the backdrop", async () => {
    const { page } = await openHelpDeck();
    const closers: [string, () => Promise<void>][] = [
      ["Escape", () => page.keyboard.press("Escape")],
      ["?", () => page.keyboard.press("?")],
      ["click", () => page.mouse.click(5, 5)],
    ];
    for (const [name, close] of closers) {
      await page.focus("#top");
      await page.keyboard.press("?");
      await page.waitForTimeout(100);
      expect(await activeId(page)).not.toBe("top");
      await close();
      await page.waitForTimeout(100);
      expect(await activeId(page), name).toBe("top");
      expect(await helpPanel(page)).toBe(false);
      expect(await inOverview(page)).toBe(false);
    }
  });

  it("AC-A11Y-14 focus goes to the page when there was none, or the element was hidden meanwhile", async () => {
    const { page } = await openHelpDeck();
    await page.keyboard.press("?");
    await page.waitForTimeout(100);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(100);
    expect(await activeId(page)).toBe("body");

    await goto(page, 0, 1);
    await page.evaluate(() => {
      const a = document.createElement("a");
      a.id = "stepLink";
      a.href = "#stepLink";
      a.textContent = "x";
      document.querySelector('bang-text[lang="en"]')!.append(a);
    });
    await page.waitForTimeout(300);
    await page.focus("#stepLink");
    await page.keyboard.press("?");
    await page.waitForTimeout(100);
    await goto(page, 0, 0);
    await page.waitForTimeout(500);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(100);
    expect(await activeId(page)).toBe("body");
  });

  it("AC-A11Y-15 swipes, edge taps and mouse flicks send nothing while the help is open", async () => {
    const { page } = await openHelpDeck({ touch: true });
    const gestures = [
      { from: [1000, 540], to: [500, 540], ms: 80 },
      { from: [1800, 540] },
      { pointerType: "mouse" as const, from: [1000, 540], to: [400, 540], ms: 40 },
    ] as Gesture[];
    await page.keyboard.press("?");
    await page.waitForTimeout(100);
    for (const g of gestures) {
      await syntheticGesture(page, g);
      await page.waitForTimeout(150);
      expect(await state(page)).toEqual({ stop: 0, step: 0 });
    }
    await page.keyboard.press("?");
    await page.waitForTimeout(100);
    for (const g of gestures) {
      const before = await state(page);
      await syntheticGesture(page, g);
      await page.waitForTimeout(500);
      expect(await state(page)).not.toEqual(before);
    }
  });
});
