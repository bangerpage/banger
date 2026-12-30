import { webkit, type Browser, type Page, type Route } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, openDeck, openDeckIn, serveCore, type CoreServer, type Deck, type OpenOptions } from "./helpers.js";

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

interface Report {
  ok: boolean;
  failed: { selector: string }[];
  warnings: string[];
  diagnostics?: { code: string; measured?: { fontPx: number } }[];
}

function deckHtml(body: string, root = 'theme="light"', lang = "en"): string {
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>roadmap</title></head><body>
<script type="module" src="/dist/index.js"></script>
<bang-root ${root}>${body}</bang-root></body></html>`;
}

async function openHtml(html: string, opts: OpenOptions = {}, on: Browser = browser): Promise<Deck> {
  const name = `roadmap-${counter++}`;
  server.virtual.set(name, html);
  const deck = await openDeck(on, server, `virtual/${name}.html`, opts);
  opened.push(deck);
  return deck;
}

async function openFixture(opts: OpenOptions = {}): Promise<Deck> {
  const deck = await openDeck(browser, server, "roadmap.html", opts);
  opened.push(deck);
  return deck;
}

/** The first drawing of a deck never slides; wait until the root has settled before testing a slide. */
const settled = (page: Page) =>
  page.waitForFunction(() => !document.querySelector("bang-root")!.hasAttribute("data-bang-settling"), undefined, { polling: 20 });

const ready = (page: Page) => page.evaluate(() => (document.querySelector("bang-root") as unknown as { ready(): Promise<Report> }).ready());

/** Moves without waiting for the camera; resolves once every roadmap has drawn the new window. */
async function go(page: Page, stop: number, step: number | "last" = 0): Promise<void> {
  await page.evaluate(
    async ([s, k]) => {
      const root = document.querySelector("bang-root") as unknown as { goto(stop: number, step: number | "last"): Promise<void> };
      void root.goto(s as number, k as number | "last");
      await new Promise((r) => setTimeout(r, 0));
      await Promise.all([...document.querySelectorAll("bang-roadmap")].map((r) => (r as unknown as { updateComplete: Promise<unknown> }).updateComplete));
    },
    [stop, step] as const,
  );
}

/** The axis texts a screen reader can reach, in order. */
const readable = (page: Page, id: string) =>
  page.evaluate((id) => {
    const r = document.getElementById(id)!;
    return [...r.shadowRoot!.querySelectorAll(".tick")].filter((t) => !t.hasAttribute("aria-hidden")).map((t) => t.textContent!.trim());
  }, id);

/** The axis texts drawn (not `off`) inside the window, in order; drawn ticks outside it wait behind the track clip. */
const drawnTicks = (page: Page, id: string, row: "top" | "bottom") =>
  page.evaluate(
    ([id, row]) => {
      const r = document.getElementById(id)!;
      return [...r.shadowRoot!.querySelectorAll<HTMLElement>(`.tick.${row}:not(.off)`)]
        .filter((t) => Number(t.dataset.b) > 0.001 && Number(t.dataset.a) < 99.999)
        .map((t) => t.textContent!.trim());
    },
    [id, row] as const,
  );

/** The opacity of each named axis text (ticks and headings), as drawn now. */
const tickOpacity = (page: Page, id: string) =>
  page.evaluate((id) => {
    const r = document.getElementById(id)!;
    return Object.fromEntries([...r.shadowRoot!.querySelectorAll(".tick")].map((t) => [t.textContent!.trim(), getComputedStyle(t).opacity]));
  }, id);

const detailOpen = (page: Page, id: string) =>
  page.evaluate((id) => {
    const r = document.getElementById(id)!;
    return [...r.shadowRoot!.querySelectorAll(".slot.detail")].some((s) => !s.classList.contains("off"));
  }, id);

const animations = (page: Page, id: string) => page.evaluate((id) => document.getElementById(id)!.shadowRoot!.getAnimations().length, id);

/** The left edges of every band, line and tick of a roadmap, in layout px from the roadmap's left (the camera may still move or zoom), in a fixed order. */
async function lefts(page: Page, id: string): Promise<number[]> {
  return page.evaluate((id) => {
    const r = document.getElementById(id)!;
    const box = r.getBoundingClientRect();
    const scale = box.width / r.offsetWidth;
    return [...r.shadowRoot!.querySelectorAll(".slot, .line, .tick")].map((el) => (el.getBoundingClientRect().left - box.left) / scale);
  }, id);
}

/** Pauses every running transition of the roadmap at `fraction` of its duration and reads the left edges. */
async function leftsAt(page: Page, id: string, fraction: number): Promise<number[]> {
  return page.evaluate(
    ([id, fraction]) => {
      const r = document.getElementById(id as string)!;
      for (const a of r.shadowRoot!.getAnimations()) {
        a.pause();
        const duration = Number(a.effect?.getTiming().duration) || 0;
        a.currentTime = duration * (fraction as number);
      }
      const box = r.getBoundingClientRect();
      const scale = box.width / r.offsetWidth;
      return [...r.shadowRoot!.querySelectorAll(".slot, .line, .tick")].map((el) => (el.getBoundingClientRect().left - box.left) / scale);
    },
    [id, fraction] as const,
  );
}

const finish = (page: Page, id: string) =>
  page.evaluate((id) => {
    for (const a of document.getElementById(id)!.shadowRoot!.getAnimations()) a.finish();
  }, id);

/** The share of the move each element has made; every element that moves must share one value. */
function progress(before: number[], now: number[], after: number[]): number[] {
  const out: number[] = [];
  before.forEach((b, i) => {
    const span = after[i] - b;
    if (Math.abs(span) > 4) out.push((now[i] - b) / span);
  });
  return out;
}

/** Arrival positions written by the roadmap (data-a, in % of the track) against where each band is drawn. */
const arrivalGaps = (page: Page, id: string) =>
  page.evaluate((id) => {
    const r = document.getElementById(id)!;
    const track = r.shadowRoot!.querySelector(".track")!.getBoundingClientRect();
    return [...r.shadowRoot!.querySelectorAll<HTMLElement>(".slot")]
      .filter((s) => !s.classList.contains("hidden"))
      .map((s) => Math.abs(s.getBoundingClientRect().left - track.left - (Number(s.dataset.a) / 100) * track.width));
  }, id);

const YEAR = `
  <bang-roadmap id="y" from="2027-01" to="2027-12">
    <bang-lane label="Product">
      <bang-plan from="2027-01" to="2027-03" label="Base"><bang-plan from="2027-01" to="2027-02" label="Design"></bang-plan></bang-plan>
      <bang-plan from="2027-04" to="2027-06" label="Beta"><bang-plan from="2027-04" to="2027-05" label="Invite"></bang-plan></bang-plan>
      <bang-plan from="2027-07" to="2027-12" label="Release"></bang-plan>
    </bang-lane>
    <bang-lane label="Sales">
      <bang-plan from="2027-02" to="2027-05" label="First"></bang-plan>
      <bang-plan from="2027-06" to="2027-12" label="Wider"></bang-plan>
    </bang-lane>
  </bang-roadmap>`;

describe("roadmap", () => {
  it("restores the same windows on jump reload overview and sync", async () => {
    const body = `
<bang-frame id="a" at="0,0" span="2,1">
  ${YEAR.replace('id="y"', 'id="ra"')}
  <bang-frame id="c" at="1,0"><bang-roadmap id="rc" from="2027-01" to="2027-12"><bang-lane label="Child"><bang-plan from="2027-07" to="2027-09" label="Late"></bang-plan></bang-lane></bang-roadmap></bang-frame>
</bang-frame>
<bang-frame id="b" at="2,0"><bang-roadmap id="rb" from="1" to="10" tick="W{n}"><bang-lane label="Weeks"><bang-plan from="3" to="5" label="Mid"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-path>
  <bang-stop frame="a" window="2027-Q1"></bang-stop>
  <bang-stop frame="a" window="2027-Q2"></bang-stop>
  <bang-stop frame="b" window="3/5"></bang-stop>
  <bang-stop frame="c" window="2027-Q3"></bang-stop>
  <bang-stop overview></bang-stop>
  <bang-stop frame="a"></bang-stop>
</bang-path>`;
    const html = deckHtml(body);
    const { page, context } = await openHtml(html);
    const name = `roadmap-${counter - 1}`;
    const shot = async (p: Page) => ({ ra: await readable(p, "ra"), rb: await readable(p, "rb"), rc: await readable(p, "rc") });
    const bySteps: Awaited<ReturnType<typeof shot>>[] = [];
    await ready(page);
    for (let i = 0; i < 6; i++) {
      if (i > 0) {
        await page.evaluate(() => (document.querySelector("bang-root") as unknown as { next(): Promise<void> }).next());
        await ready(page);
      }
      bySteps.push(await shot(page));
    }
    expect(bySteps[0].ra.slice(0, 4)).toEqual(["Q1", "Jan", "Feb", "Mar"]);
    expect(bySteps[0].rb).toContain("W3");
    expect(bySteps[0].rb).not.toContain("W6");
    expect(bySteps[0].rc).toContain("Q3");
    expect(bySteps[1].ra).toContain("Q2");
    expect(bySteps[3].ra).toEqual(bySteps[1].ra);
    expect(bySteps[4]).toEqual(bySteps[3]);
    expect(bySteps[5].ra).toEqual(["Q1", "Q2", "Q3", "Q4"]);

    // Backwards, by direct jumps, and after a reload on each stop.
    for (let i = 5; i >= 0; i--) {
      await go(page, i);
      await ready(page);
      expect(await shot(page), `goto ${i}`).toEqual(bySteps[i]);
    }
    for (const i of [3, 0, 5, 2]) {
      const fresh = await openDeckIn(context, server, `virtual/${name}.html`, { hash: `#stop=${i}&step=0` });
      await ready(fresh);
      expect(await shot(fresh), `reload ${i}`).toEqual(bySteps[i]);
      await fresh.close();
    }
    // The overview of the talk keeps the windows last shown.
    await go(page, 3);
    await page.evaluate(() => (document.querySelector("bang-root") as unknown as { overview(on: boolean): Promise<boolean> }).overview(true));
    await ready(page);
    expect(await shot(page)).toEqual(bySteps[3]);

    // A second window of the same deck follows by sync and shows the same windows.
    const follower = await openDeckIn(context, server, `virtual/${name}.html`);
    await ready(follower);
    for (const i of [2, 1, 5]) {
      await go(page, i);
      await follower.waitForFunction((s) => (document.querySelector("bang-root") as unknown as { getState(): { stop: number } }).getState().stop === s, i, { polling: 20 });
      await ready(follower);
      expect(await shot(follower), `sync ${i}`).toEqual(bySteps[i]);
    }
    const report = await ready(page);
    expect(report.warnings.filter((w) => w.includes("show the same picture"))).toEqual([]);
  });

  it("keeps the camera lane labels and rows fixed and opens detail at half", async () => {
    const { page } = await openFixture();
    const layout = () =>
      page.evaluate(() => {
        const r = document.getElementById("year")!;
        const names = [...r.shadowRoot!.querySelectorAll<HTMLElement>(".lane-name")];
        const canvas = document.querySelector("bang-root")!.shadowRoot!.querySelector<HTMLElement>(".canvas")!;
        return {
          camera: canvas.style.transform,
          names: names.map((n) => {
            const b = n.getBoundingClientRect();
            return [Math.round(b.left), Math.round(b.top), getComputedStyle(n).fontSize];
          }),
          rows: [...r.shadowRoot!.querySelectorAll<HTMLElement>(".slot.big")].map((s) => s.dataset.top),
        };
      });
    await ready(page);
    const first = await layout();
    const opened: boolean[] = [];
    for (let i = 0; i < 5; i++) {
      await go(page, i);
      await ready(page);
      await finish(page, "year");
      const now = await layout();
      expect(now.camera).toBe(first.camera);
      expect(now.names).toEqual(first.names);
      opened.push(await detailOpen(page, "year"));
      // Far, a band's data-top is its row; near, it is the px of that row, so the order is the same.
      const order = (rows: (string | undefined)[]) => rows.map((r) => Number(r)).map((v, k, all) => all.filter((w) => w < v).length);
      expect(order(now.rows)).toEqual(order(first.rows));
    }
    expect(opened).toEqual([false, true, true, true, false]);

    const frame = (id: string, from: string, to: string) =>
      `<bang-frame id="${id}" at="${counter},0"><bang-roadmap id="${id}-r" from="${from}" to="${to}"><bang-lane label="L"><bang-plan from="${from}" to="${to}" label="All"><bang-plan from="${from}" to="${from}" label="Start"></bang-plan></bang-plan></bang-lane></bang-roadmap></bang-frame>`;
    const windows = [
      ["y7", "2027-Q2/2027-Q3", true],
      ["y7", "2027-Q3/2027-Q4", true],
      ["y7", "2027-Q1/2027-Q3", false],
      ["y7", "2027-Q3/2027-Q4", true],
      ["y7", "2027-07-01/2027-12-30", true],
      ["y7", "2027-07-02/2027-12-31", true],
      ["y7", "2027-06-30/2027-12-31", false],
      ["y8", "2028-Q2/2028-Q3", true],
      ["odd", "2027-07-02/2027-12-31", false],
      ["odd", "2027-07-04/2027-12-31", true],
    ] as const;
    const body = `${frame("y7", "2027-01", "2027-12").replace(/at="\d+,0"/, 'at="0,0"')}${frame("y8", "2028-01", "2028-12").replace(/at="\d+,0"/, 'at="1,0"')}${frame("odd", "2027-01-02", "2028-01-01").replace(/at="\d+,0"/, 'at="2,0"')}
<bang-path>${windows.map(([f, w]) => `<bang-stop frame="${f}" window="${w}"></bang-stop>`).join("")}</bang-path>`;
    const half = await openHtml(deckHtml(body));
    await ready(half.page);
    for (let i = 0; i < windows.length; i++) {
      const [f, w, open] = windows[i];
      await go(half.page, i);
      await ready(half.page);
      expect(await detailOpen(half.page, `${f}-r`), w).toBe(open);
      const months = await drawnTicks(half.page, `${f}-r`, "bottom");
      expect(months.length > 0, `${w} months`).toBe(open);
    }
  });

  for (const engine of ["chromium", "webkit"] as const) {
    it(`transitions in live and honors motion and initial mode (${engine})`, async () => {
      const on = engine === "webkit" ? await webkit.launch() : browser;
      try {
        const body = `
<bang-frame id="f" at="0,0">${YEAR}</bang-frame>
<bang-frame id="w" at="1,0">
  <bang-roadmap id="n" from="1" to="9" tick="{n}">
    <bang-period id="early" from="1" to="4" label="Early"></bang-period>
    <bang-period id="late" from="7" to="9" label="Late"></bang-period>
    <bang-lane label="Team"><bang-plan from="1" to="4" label="One"></bang-plan><bang-plan from="7" to="9" label="Two"></bang-plan></bang-lane>
  </bang-roadmap>
</bang-frame>
<bang-path>
  <bang-stop frame="f"></bang-stop>
  <bang-stop frame="f" window="2027-Q1"></bang-stop>
  <bang-stop frame="f" window="2027-Q2"></bang-stop>
  <bang-stop frame="f" window="2027-Q2/2027-Q3"></bang-stop>
  <bang-stop frame="w" window="early"></bang-stop>
  <bang-stop frame="w" window="late"></bang-stop>
</bang-path>`;
        const html = deckHtml(body);
        const deck = await openHtml(html, { hash: "#stop=1&step=0" }, on);
        const { page } = deck;
        await ready(page);
        // A direct link draws at once.
        expect(await animations(page, "y")).toBe(0);
        await settled(page);

        const before = await lefts(page, "y");
        await go(page, 2);
        const state = await page.evaluate(() => {
          const r = document.getElementById("y")!;
          const slot = r.shadowRoot!.querySelector(".slot")!;
          return `${getComputedStyle(slot).transitionProperty} ${getComputedStyle(slot).transitionDuration} ${slot.getAttribute("style")} ${matchMedia("(prefers-reduced-motion: reduce)").matches}`;
        });
        expect(await animations(page, "y"), state).toBeGreaterThan(0);
        const at = [await leftsAt(page, "y", 0.25), await leftsAt(page, "y", 0.5), await leftsAt(page, "y", 0.75)];
        // Q1 and Q2 share the unit and the interval: the headings slide through the track clip rather than fade.
        await leftsAt(page, "y", 0.5);
        const mid = await tickOpacity(page, "y");
        for (const name of ["Q1", "Q2", "Jan", "Feb", "Mar", "Apr", "May", "Jun"]) expect(mid[name], name).toBe("1");
        await finish(page, "y");
        const after = await lefts(page, "y");
        for (const now of at) {
          const shares = progress(before, now, after);
          expect(shares.length).toBeGreaterThan(8);
          expect(Math.max(...shares) - Math.min(...shares)).toBeLessThan(0.02);
        }
        expect(await drawnTicks(page, "y", "top")).toContain("Q2");
        expect(await drawnTicks(page, "y", "bottom")).toEqual(["Apr", "May", "Jun"]);

        // The gap between periods keeps a line at each side: the end of 1-4 (5) and the start of 7-9 (7).
        await go(page, 4);
        await ready(page);
        await finish(page, "n");
        const lines = await page.evaluate(() => {
          const r = document.getElementById("n")!;
          return [...r.shadowRoot!.querySelectorAll<HTMLElement>(".line")].map((l) => parseFloat(l.style.left));
        });
        // The window 1-4 spans 4 units, so 5 is at 100% and 7 at 150%.
        expect(lines.some((v) => Math.abs(v - 100) < 0.01)).toBe(true);
        expect(lines.some((v) => Math.abs(v - 150) < 0.01)).toBe(true);
        const nBefore = await lefts(page, "n");
        await go(page, 5);
        const nMid = await leftsAt(page, "n", 0.5);
        await finish(page, "n");
        const nShares = progress(nBefore, nMid, await lefts(page, "n"));
        expect(Math.max(...nShares) - Math.min(...nShares)).toBeLessThan(0.02);

        // Pressing on quickly, with windows of different lengths, lands on the last stop.
        await go(page, 1);
        await go(page, 3);
        await go(page, 2);
        await go(page, 0);
        await page.waitForFunction(() => document.getElementById("y")!.shadowRoot!.getAnimations().length === 0, undefined, { polling: 50 });
        expect(Math.max(...(await arrivalGaps(page, "y")))).toBeLessThan(1.5);

        // m to none in the middle of a move stops it at the arrival values; smooth again slides again.
        await go(page, 1);
        expect(await animations(page, "y")).toBeGreaterThan(0);
        await page.keyboard.press("m");
        await page.keyboard.press("m");
        expect(await animations(page, "y")).toBe(0);
        expect(Math.max(...(await arrivalGaps(page, "y")))).toBeLessThan(1.5);
        await go(page, 2);
        expect(await animations(page, "y")).toBe(0);
        await page.keyboard.press("m");
        await go(page, 3);
        expect(await animations(page, "y")).toBeGreaterThan(0);

        // A stop's motion="none" cuts only the camera.
        const cut = await openHtml(html.replace('<bang-stop frame="f" window="2027-Q2"></bang-stop>', '<bang-stop frame="f" window="2027-Q2" motion="none"></bang-stop>'), { hash: "#stop=1&step=0" }, on);
        await ready(cut.page);
        await settled(cut.page);
        await go(cut.page, 2);
        expect(await animations(cut.page, "y")).toBeGreaterThan(0);

        for (const opts of [{ reducedMotion: "reduce" as const }, { query: "mode=export" }]) {
          const still = await openHtml(html, { ...opts, hash: "#stop=1&step=0" }, on);
          await ready(still.page);
          await settled(still.page);
          await go(still.page, 2);
          expect(await animations(still.page, "y"), JSON.stringify(opts)).toBe(0);
        }
        const none = await openHtml(html.replace('<bang-root theme="light">', '<bang-root theme="light" motion="none">'), { hash: "#stop=1&step=0" }, on);
        await ready(none.page);
        await settled(none.page);
        await go(none.page, 2);
        expect(await animations(none.page, "y")).toBe(0);

        const presenter = await openHtml(html, { query: "mode=presenter" }, on);
        const shown = await presenter.page.evaluate(() => ({
          status: !!document.querySelector("bang-root")!.shadowRoot!.querySelector(".presenter"),
          transition: getComputedStyle(document.getElementById("y")!).getPropertyValue("--bang-roadmap-transition").trim(),
        }));
        expect(shown).toEqual({ status: true, transition: "none" });
      } finally {
        if (on !== browser) await on.close();
      }
    });
  }

  it("cuts unsafe projections without collapsed bands in flight", async () => {
    const body = `
<bang-frame id="s" at="0,0"><bang-roadmap id="safe" from="0" to="100"><bang-lane label="L"><bang-plan from="50" to="50" label="x"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-frame id="m" at="1,0"><bang-roadmap id="mid" from="0" to="10000"><bang-lane label="L"><bang-plan from="5000" to="5000" label="x"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-frame id="h" at="2,0"><bang-roadmap id="huge" from="0" to="1000000000"><bang-lane label="L"><bang-plan id="p1" from="100000000" to="100000000" label="a"></bang-plan><bang-plan id="p9" from="900000000" to="900000000" label="b"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-frame id="d" at="3,0"><bang-roadmap id="date" from="2020-01" to="2029-12"><bang-lane label="L"><bang-plan from="2025-04" to="2025-09" label="x"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-path>
  <bang-stop frame="s" window="0"></bang-stop>
  <bang-stop frame="s" window="100"></bang-stop>
  <bang-stop frame="m" window="0"></bang-stop>
  <bang-stop frame="m" window="5000"></bang-stop>
  <bang-stop frame="h" window="100000000"></bang-stop>
  <bang-stop frame="h" window="900000000"></bang-stop>
  <bang-stop frame="d" window="2025-06-15"></bang-stop>
  <bang-stop frame="d" window="2025-Q2"></bang-stop>
  <bang-stop frame="d" window="2025-Q3"></bang-stop>
</bang-path>`;
    const { page } = await openHtml(deckHtml(body));
    await ready(page);
    await settled(page);
    await go(page, 1);
    expect(await animations(page, "safe")).toBeGreaterThan(0);
    const inFlight = await page.evaluate(() => {
      const r = document.getElementById("safe")!;
      for (const a of r.shadowRoot!.getAnimations()) {
        a.pause();
        a.currentTime = (Number(a.effect?.getTiming().duration) || 0) / 2;
      }
      const track = r.shadowRoot!.querySelector(".track")!.getBoundingClientRect();
      const band = r.shadowRoot!.querySelector(".slot .band")!.getBoundingClientRect();
      return { width: band.width, inside: band.right > track.left && band.left < track.right };
    });
    expect(inFlight.width).toBeGreaterThan(0);
    expect(inFlight.inside).toBe(true);

    for (const [id, stop] of [["mid", 3], ["huge", 5]] as const) {
      await go(page, stop - 1);
      await ready(page);
      await go(page, stop);
      expect(await animations(page, id), id).toBe(0);
      const check = () =>
        page.evaluate((id) => {
          const r = document.getElementById(id)!;
          const track = r.shadowRoot!.querySelector(".track")!.getBoundingClientRect();
          return [...r.shadowRoot!.querySelectorAll<HTMLElement>(".slot")].map((s) => {
            const b = s.getBoundingClientRect();
            const shown = getComputedStyle(s).visibility !== "hidden";
            return { shown, full: Math.abs(b.left - track.left) < 1 && Math.abs(b.right - track.right) < 1 };
          });
        }, id);
      const arrived = await check();
      expect(arrived.filter((s) => s.shown)).toEqual([{ shown: true, full: true }]);
      await page.waitForTimeout(200);
      expect(await check()).toEqual(arrived);
      expect(await animations(page, id)).toBe(0);
    }

    // After a cut on a date axis, a move between two safe windows slides from where the cut left it.
    await go(page, 6);
    await ready(page);
    await go(page, 7);
    expect(await animations(page, "date")).toBe(0);
    await ready(page);
    const start = await lefts(page, "date");
    await go(page, 8);
    expect(await animations(page, "date")).toBeGreaterThan(0);
    const zero = await leftsAt(page, "date", 0);
    start.forEach((v, i) => expect(Math.abs(zero[i] - v)).toBeLessThan(1));
  });

  it("fits durable labels after delayed fonts and reports current overflow", async () => {
    const theme = JSON.stringify({ fontSans: '"Banger Test Narrow", sans-serif', fontFiles: [{ family: "Banger Test Narrow", src: "fonts/narrow.woff2", weight: [100, 900] }] });
    const body = `<bang-theme><script type="application/json">${theme}</script></bang-theme>
<bang-frame id="a" at="0,0"><bang-roadmap id="r" from="1" to="10"><bang-lane label="L"><bang-plan from="2" to="2" label="ABCDEFGHIJ"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-path><bang-stop frame="a"></bang-stop></bang-path>`;
    const html = deckHtml(body, 'theme="custom"');
    const label = (page: Page) =>
      page.evaluate(() => {
        const text = document.getElementById("r")!.shadowRoot!.querySelector<HTMLElement>(".slot .text")!;
        return getComputedStyle(text).opacity;
      });
    let release: (() => void) | null = null;
    const held = new Promise<void>((resolve) => (release = resolve));
    const delayed = await openHtml(html, {
      routes: (page) =>
        page.route("**/narrow.woff2", async (route: Route) => {
          await held;
          await route.continue();
        }),
    });
    await delayed.page.waitForFunction(() => !!document.getElementById("r")?.shadowRoot?.querySelector(".slot .text"), undefined, { polling: 20 });
    await delayed.page.waitForTimeout(100);
    expect(await label(delayed.page)).toBe("0");
    release!();
    await ready(delayed.page);
    expect(await label(delayed.page)).toBe("1");

    const failed = await openHtml(html, { routes: (page) => page.route("**/narrow.woff2", (route: Route) => route.abort()) });
    await ready(failed.page);
    expect(await label(failed.page)).toBe("0");

    // A frame shown small: a hidden label is left out of the size check, a label that fits is checked.
    const small = (text: string) => `
<bang-frame id="big" at="0,0" span="2,2"><bang-roadmap id="s" from="1" to="40"><bang-period from="1" to="40" label="X"></bang-period><bang-lane label=""><bang-plan from="1" to="${text === "x" ? 40 : 1}" label="${text}"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-path><bang-stop frame="big"></bang-stop></bang-path>`;
    const bandPx = async (text: string) => {
      const { page } = await openHtml(deckHtml(small(text)));
      const report = await ready(page);
      return (report.diagnostics ?? []).filter((d) => d.code === "seen-size" && d.measured?.fontPx === 32).length;
    };
    expect(await bandPx("A label far too long for one unit")).toBe(0);
    expect(await bandPx("x")).toBeGreaterThan(0);

    // The overflow of a band shown whole is reported; one cut at an edge is not; another stop clears it.
    const over = `
<bang-frame id="o" at="0,0"><bang-roadmap id="ov" from="1" to="10"><bang-lane label="L"><bang-plan id="long" from="5" to="6" label="A label far too long for two of ten units, and longer"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-path><bang-stop frame="o"></bang-stop><bang-stop frame="o" window="6/9"></bang-stop><bang-stop frame="o" window="8/10"></bang-stop><bang-stop frame="o" window="5/6"></bang-stop></bang-path>`;
    const { page } = await openHtml(deckHtml(over));
    const fits = (r: Report) => r.warnings.filter((w) => w.endsWith("bang-plan#long: the label does not fit in its band by ") || w.includes("bang-plan#long: the label does not fit"));
    expect(fits(await ready(page))).toHaveLength(1);
    for (const stop of [1, 2, 3]) {
      await go(page, stop);
      expect(fits(await ready(page)), `stop ${stop}`).toEqual([]);
    }
    await go(page, 0);
    expect(fits(await ready(page))).toHaveLength(1);
  });

  it("mirrors step and lit and reports unsupported authored targets", async () => {
    const body = `
<bang-frame id="a" at="0,0">
  <bang-roadmap id="r" from="1" to="8">
    <bang-period id="p" from="1" to="4" label="P" data-lit="not a range"></bang-period>
    <bang-lane id="l1" label="One" data-step="1">
      <bang-plan id="p1" from="1" to="2" label="Parent"><bang-plan id="d1" from="1" to="1" label="Child"></bang-plan></bang-plan>
    </bang-lane>
    <bang-lane id="l2" label="Two">
      <bang-plan id="lit" from="3" to="4" label="Lit" data-lit="2"></bang-plan>
      <bang-plan id="both" from="5" to="6" label="Both" data-step="2"></bang-plan>
    </bang-lane>
  </bang-roadmap>
  <bang-pen target="p1"></bang-pen>
  <bang-bubble id="b-period" from="p" at="300,900"><bang-text>Hi</bang-text></bang-bubble>
  <bang-bubble id="b-plan" from="lit" at="900,900"><bang-text>Hi</bang-text></bang-bubble>
  <bang-bubble id="b-none" at="1500,900"><bang-text>Hi</bang-text></bang-bubble>
</bang-frame>
<bang-frame id="b" at="1,0">
  <bang-roadmap id="bad" from="9" to="1"><bang-lane label="X" data-step="7"></bang-lane></bang-roadmap>
  <bang-roadmap id="deep" from="1" to="8">
    <span data-step="1001">loose</span>
    <bang-plan from="1" to="2" label="No lane"></bang-plan>
    <bang-lane label="L">
      <bang-plan from="9" to="10" label="Outside" data-step="2"></bang-plan>
      <bang-plan from="1" to="3" label="Top"><span data-step="1001">x</span><bang-plan from="1" to="2" label="Detail"><bang-plan from="1" to="1" label="Too deep" data-step="1001"></bang-plan></bang-plan>
        <bang-frame id="detail"><bang-text>hidden</bang-text></bang-frame>
      </bang-plan>
    </bang-lane>
  </bang-roadmap>
</bang-frame>
<bang-path>
  <bang-stop frame="a"></bang-stop>
  <bang-stop frame="a" focus="d1"></bang-stop>
  <bang-stop frame="b"></bang-stop>
  <bang-stop frame="detail"></bang-stop>
</bang-path>`;
    const { page } = await openHtml(deckHtml(body));
    await ready(page);
    const path = await page.evaluate(() => (document.querySelector("bang-root") as unknown as { getPath(): { kind: string; steps: number }[] }).getPath());
    expect(path.map((s) => s.steps)).toEqual([2, 0, 0, 0]);
    expect(path[3].kind).toBe("overview");
    const marks = (step: number) =>
      page.evaluate(async (step) => {
        await (document.querySelector("bang-root") as unknown as { goto(s: number, k: number): Promise<void> }).goto(0, step);
        const r = document.getElementById("r") as unknown as HTMLElement & { updateComplete: Promise<unknown> };
        await r.updateComplete;
        const slot = (label: string) => [...r.shadowRoot!.querySelectorAll(".slot")].find((s) => s.querySelector(".text")!.textContent === label)!;
        const cs = (label: string) => getComputedStyle(slot(label));
        return {
          parent: cs("Parent").visibility,
          child: cs("Child").visibility,
          lit: cs("Lit").opacity,
          both: cs("Both").visibility,
          name: getComputedStyle(r.shadowRoot!.querySelector(".lane-name")!).visibility,
        };
      }, step);
    expect(await marks(0)).toMatchObject({ parent: "hidden", child: "hidden", lit: "0.5", both: "hidden", name: "hidden" });
    expect(await marks(1)).toMatchObject({ parent: "visible", lit: "0.5", both: "hidden", name: "visible" });
    expect(await marks(2)).toMatchObject({ parent: "visible", lit: "1", both: "visible" });
    // A mark goes once its attribute does.
    await page.evaluate(() => document.getElementById("both")!.removeAttribute("data-step"));
    expect(await marks(0)).toMatchObject({ both: "visible" });
    await page.evaluate(() => document.getElementById("both")!.setAttribute("data-step", "2"));
    expect(await marks(0)).toMatchObject({ both: "hidden" });
    await page.evaluate(() => document.getElementById("both")!.setAttribute("data-step", "soon"));
    expect(await marks(0)).toMatchObject({ both: "visible" });
    await page.evaluate(() => document.getElementById("lit")!.removeAttribute("data-lit"));
    expect(await marks(0)).toMatchObject({ lit: "1" });
    await page.evaluate(() => document.getElementById("lit")!.setAttribute("data-lit", "2"));
    expect(await marks(0)).toMatchObject({ lit: "0.5" });
    await page.evaluate(() => document.getElementById("lit")!.setAttribute("data-lit", "later"));
    expect(await marks(0)).toMatchObject({ lit: "1" });
    // Put the deck back so the warnings below see only the authored mistakes.
    await page.evaluate(() => {
      document.getElementById("both")!.removeAttribute("data-step");
      document.getElementById("lit")!.setAttribute("data-lit", "2");
    });

    await go(page, 1);
    const report = await ready(page);
    const warnings = report.warnings.join("\n");
    expect(warnings).toContain("bang-pen");
    expect(warnings).toMatch(/target="p1" is a lane, plan or period of a bang-roadmap/);
    expect(warnings).toMatch(/from="lit" is a lane, plan or period of a bang-roadmap/);
    expect(warnings).toMatch(/from="p" is a lane, plan or period of a bang-roadmap/);
    // Balloons aimed at a plan or a period draw the same outline as one without a speaker: no tail.
    const outlines = await page.evaluate(() =>
      ["b-period", "b-plan", "b-none"].map((id) => document.getElementById(id)!.shadowRoot!.querySelector("path")!.getAttribute("d")),
    );
    expect(outlines[0]).toBe(outlines[2]);
    expect(outlines[1]).toBe(outlines[2]);
    expect(warnings).toMatch(/focus="d1" names a lane, plan or period/);
    expect(report.warnings.filter((w) => w.includes("bang-period#p") && w.includes("data-lit"))).toEqual([
      "bang-period#p: data-lit has no effect on a bang-period; put it on a bang-lane or bang-plan",
    ]);
    expect(warnings).not.toContain("not a range");
    expect(warnings).toContain("bang-roadmap#bad: from and to must both be dates");
    expect(warnings).toContain("too deep");
    expect(warnings).toContain("a bang-plan must be inside a bang-lane");
    expect(warnings).toContain('<bang-stop frame="detail"> does not match any bang-frame');
    const pen = await page.evaluate(() => document.querySelector("bang-pen")!.shadowRoot!.querySelectorAll("path").length);
    expect(pen).toBe(0);
    // The camera shows the whole frame for a focus on a plan.
    const camera = await page.evaluate(() => (document.querySelector("bang-root") as unknown as { getPath(): { rect: { w: number } }[] }).getPath()[1].rect.w);
    expect(camera).toBe(1920);

    const auto = (steps: string) => `
<bang-frame id="a" at="0,0"><bang-roadmap from="1" to="8"><bang-lane label="L"><bang-plan from="9" to="10" label="Out" data-step="2"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-path><bang-stop frame="a"${steps}></bang-stop></bang-path>`;
    for (const [steps, expected] of [["", 0], [' steps="3"', 3]] as const) {
      const deck = await openHtml(deckHtml(auto(steps)));
      const p = await deck.page.evaluate(() => (document.querySelector("bang-root") as unknown as { getPath(): { steps: number }[] }).getPath());
      expect(p[0].steps).toBe(expected);
    }

    // A fade on a lane reaches its name, plans and details; a fade on a plan reaches its details; each is applied once.
    const fade = `
<bang-frame id="a" at="0,0">
  <bang-roadmap id="fr" from="1" to="8">
    <bang-lane label="Faded lane" data-lit="1"><bang-plan from="1" to="2" label="LP"><bang-plan from="1" to="1" label="LD"></bang-plan></bang-plan></bang-lane>
    <bang-lane label="Plain lane"><bang-plan from="1" to="2" label="PP" data-lit="1"><bang-plan from="1" to="1" label="PD"></bang-plan></bang-plan><bang-plan from="3" to="4" label="Q"></bang-plan></bang-lane>
  </bang-roadmap>
</bang-frame>
<bang-path><bang-stop frame="a" window="1/4"></bang-stop></bang-path>`;
    const faded = await openHtml(deckHtml(fade));
    await ready(faded.page);
    const opacity = () =>
      faded.page.evaluate(() => {
        const r = document.getElementById("fr")!.shadowRoot!;
        const out: Record<string, string> = {};
        for (const n of r.querySelectorAll(".lane-name")) out[n.textContent!.trim()] = getComputedStyle(n).opacity;
        for (const s of r.querySelectorAll(".slot")) out[s.querySelector(".text")!.textContent!.trim()] = getComputedStyle(s).opacity;
        return out;
      });
    expect(await opacity()).toEqual({ "Faded lane": "0.5", "Plain lane": "1", LP: "0.5", LD: "0.5", PP: "0.5", PD: "0.5", Q: "1" });
    await go(faded.page, 0, 1);
    await finish(faded.page, "fr");
    expect(await opacity()).toEqual({ "Faded lane": "1", "Plain lane": "1", LP: "1", LD: "1", PP: "1", PD: "1", Q: "1" });
  });

  it("attributes and clears current window warnings", async () => {
    const body = `
<bang-frame id="a" at="0,0"><bang-roadmap id="ra" from="1" to="10"><bang-period id="k" from="1" to="3" label="K"></bang-period><bang-lane label="L"></bang-lane></bang-roadmap></bang-frame>
<bang-frame id="b" at="1,0"><bang-roadmap id="rb" from="1" to="3"><bang-lane label="L"></bang-lane></bang-roadmap></bang-frame>
<bang-frame id="plain" at="2,0"><bang-text>No roadmap</bang-text></bang-frame>
<bang-path>
  <bang-stop frame="a" window="nope"></bang-stop>
  <bang-stop frame="a" window="nope"></bang-stop>
  <bang-stop frame="a" window="k"></bang-stop>
  <bang-stop frame="b"></bang-stop>
  <bang-stop frame="a" window="8/12"></bang-stop>
  <bang-stop frame="b" window="7"></bang-stop>
  <bang-stop overview window="7"></bang-stop>
  <bang-stop frame="plain" window="7"></bang-stop>
</bang-path>`;
    const { page, warnings: logged } = await openHtml(deckHtml(body));
    const unknown = (r: Report) => r.warnings.filter((w) => w.includes("does not name a bang-period"));
    let report = await ready(page);
    expect(unknown(report)).toEqual([expect.stringContaining("(stop 1)")]);
    await go(page, 3);
    report = await ready(page);
    // Frame b's stop does not hide frame a's window, which stop 2 supplies now.
    expect(unknown(report)).toEqual([]);
    await go(page, 1);
    report = await ready(page);
    expect(unknown(report)).toEqual([expect.stringContaining("(stop 2)")]);
    expect(logged.filter((w) => w.includes("does not name a bang-period"))).toHaveLength(2);
    await go(page, 0);
    expect(unknown(await ready(page))).toEqual([expect.stringContaining("(stop 1)")]);
    await go(page, 2);
    expect(unknown(await ready(page))).toEqual([]);

    await go(page, 4);
    expect((await ready(page)).warnings.filter((w) => w.includes("(stop 5): window reaches outside"))).toHaveLength(1);
    await go(page, 5);
    report = await ready(page);
    expect(report.warnings.filter((w) => w.includes("(stop 6): window lies outside"))).toHaveLength(1);
    expect(report.warnings.filter((w) => w.endsWith("bang-stop:nth-of-type(7) (stop 7): window has no effect on an overview stop; it is ignored"))).toHaveLength(1);
    expect(report.warnings.filter((w) => w.endsWith('bang-stop:nth-of-type(8) (stop 8): window has no effect because frame "plain" has no bang-roadmap; it is ignored'))).toHaveLength(1);

    // Two roots on one page keep their roadmap diagnostics apart, also after a slotchange.
    const two = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>two</title></head><body>
<script type="module" src="/dist/index.js"></script>
<bang-root id="good" theme="light" style="position:absolute;inset:0 50% 0 0"><bang-frame id="g" at="0,0"><bang-roadmap from="1" to="3"><bang-lane label="L"></bang-lane></bang-roadmap></bang-frame><bang-path><bang-stop frame="g"></bang-stop></bang-path></bang-root>
<bang-root id="broken" theme="light" style="position:absolute;inset:0 0 0 50%"><bang-frame id="x" at="0,0"><bang-roadmap id="wrong" from="3" to="1"><bang-lane label="L"></bang-lane></bang-roadmap></bang-frame><bang-path><bang-stop frame="x"></bang-stop></bang-path></bang-root>
<bang-roadmap id="alone" from="3" to="1" style="position:absolute;width:400px;height:200px"><bang-lane label="L"></bang-lane></bang-roadmap>
</body></html>`;
    const pair = await openHtml(two);
    const of = (id: string) => pair.page.evaluate((id) => (document.getElementById(id) as unknown as { ready(): Promise<Report> }).ready(), id);
    const isolated = async () => {
      expect((await of("good")).warnings.filter((w) => w.includes("bang-roadmap"))).toEqual([]);
      expect((await of("broken")).warnings.filter((w) => w.includes("bang-roadmap#wrong: from and to"))).toHaveLength(1);
    };
    await isolated();
    expect(pair.warnings.filter((w) => w.includes("bang-roadmap#wrong: from and to"))).toHaveLength(1);
    await pair.page.evaluate(() => document.getElementById("broken")!.append(document.createElement("bang-frame")));
    await pair.page.waitForTimeout(100);
    await isolated();
    // A roadmap outside any bang-root prints its own diagnostics, once, and no root reports them.
    await pair.page.evaluate(async () => {
      const alone = document.getElementById("alone") as unknown as { requestUpdate(): void; updateComplete: Promise<unknown> };
      alone.requestUpdate();
      await alone.updateComplete;
    });
    expect(pair.warnings.filter((w) => w.includes("bang-roadmap#alone: from and to"))).toHaveLength(1);
    for (const id of ["good", "broken"]) expect((await of(id)).warnings.filter((w) => w.includes("alone"))).toEqual([]);
  });

  it("switches localized labels and ticks with language branches", async () => {
    const body = `
<bang-frame id="a" at="0,0">
  <bang-roadmap id="r" from="1" to="6" tick="第{n}週" tick-en="Week {n}">
    <bang-period id="p" from="1" to="3" label="準備" label-en="Prepare"></bang-period>
    <bang-lane label="商品" label-en="Product"><bang-plan from="1" to="2" label="設計" label-en="Design"></bang-plan></bang-lane>
    <bang-lane lang="en" label="Only English"></bang-lane>
  </bang-roadmap>
</bang-frame>
<bang-path><bang-stop frame="a" window="p"></bang-stop></bang-path>`;
    const { page } = await openHtml(deckHtml(body, 'theme="light" languages="ja en"', "ja"), { query: "lang=ja" });
    const names = () =>
      page.evaluate(() => {
        const r = document.getElementById("r")!.shadowRoot!;
        return {
          lanes: [...r.querySelectorAll(".lane-name")].map((n) => n.textContent!.trim()),
          plans: [...r.querySelectorAll(".slot .text")].map((n) => n.textContent!.trim()),
        };
      });
    await ready(page);
    expect(await names()).toEqual({ lanes: ["商品"], plans: ["設計"] });
    expect(await drawnTicks(page, "r", "top")).toEqual(["準備"]);
    expect((await drawnTicks(page, "r", "bottom"))[0]).toBe("第1週");
    await page.keyboard.press("l");
    await ready(page);
    expect(await names()).toEqual({ lanes: ["Product", "Only English"], plans: ["Design"] });
    expect(await drawnTicks(page, "r", "top")).toEqual(["Prepare"]);
    expect((await drawnTicks(page, "r", "bottom"))[0]).toBe("Week 1");

    const thai = `
<bang-frame id="t" at="0,0"><bang-roadmap id="th" from="2026-01" to="2030-12"><bang-lane label="L"><bang-plan from="2027-01" to="2027-06" label="x"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-path><bang-stop frame="t" window="2027/2028"></bang-stop><bang-stop frame="t" window="2027-Q1"></bang-stop></bang-path>`;
    const th = await openHtml(deckHtml(thai, 'theme="light" languages="th-TH"', "th"));
    await ready(th.page);
    const yearTicks = await th.page.evaluate(() => {
      const r = document.getElementById("th")!.shadowRoot!;
      return [...r.querySelectorAll<HTMLElement>(".tick.top:not(.off)")].filter((t) => Number(t.dataset.b) > 0.001 && Number(t.dataset.a) < 99.999).map((t) => ({ text: t.textContent!.trim(), a: Number(t.dataset.a) }));
    });
    const texts = yearTicks.map((t) => t.text).join(" ");
    expect(texts).toContain("2027");
    expect(texts).toContain("2028");
    expect(texts).not.toContain("2570");
    expect(texts).not.toContain("2571");
    // 2027-01-01 is the start of the window (0%), 2028-01-01 is 365 of 731 days in.
    expect(yearTicks.find((t) => t.text.includes("2027"))!.a).toBeCloseTo(0, 5);
    expect(yearTicks.find((t) => t.text.includes("2028"))!.a).toBeCloseTo((100 * 365) / 731, 5);
    await go(th.page, 1);
    await ready(th.page);
    const months = await th.page.evaluate(() => {
      const r = document.getElementById("th")!.shadowRoot!;
      const format = new Intl.DateTimeFormat("th-TH", { timeZone: "UTC", calendar: "gregory", month: "short" });
      const want = [0, 1, 2].map((m) => format.format(new Date(Date.UTC(2027, m, 1))));
      const got = [...r.querySelectorAll<HTMLElement>(".tick.bottom:not(.off)")].filter((t) => Number(t.dataset.b) > 0.001 && Number(t.dataset.a) < 99.999).map((t) => ({ text: t.textContent!.trim(), a: Number(t.dataset.a) }));
      return { want, got };
    });
    expect(months.got.map((m) => m.text)).toEqual(months.want);
    expect(months.got.map((m) => Math.round(m.a * 1000) / 1000)).toEqual([0, Math.round((100 * 31 * 1000) / 90) / 1000, Math.round((100 * 59 * 1000) / 90) / 1000]);
  });

  it("fits layouts and handles sparse dense long and narrow views", async () => {
    const many = Array.from({ length: 40 }, (_, i) => `<bang-plan from="${1 + (i % 5)}" to="${6 + (i % 5)}" label="Plan ${i}"></bang-plan>`).join("");
    const body = `
<bang-frame id="empty" at="0,0"><bang-roadmap id="e" from="2027-01" to="2027-12"></bang-roadmap></bang-frame>
<bang-frame id="lanes" at="1,0"><bang-roadmap id="l" from="1" to="12"><bang-lane label="Empty"></bang-lane><bang-lane label="A very long lane name that has to wrap onto more lines than one"><bang-plan from="3" to="4"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-frame id="dense" at="2,0"><bang-roadmap id="d" from="1" to="12"><bang-lane label="Many">${many}</bang-lane></bang-roadmap></bang-frame>
<bang-frame id="decade" at="3,0"><bang-roadmap id="y10" from="2017" to="2026" tick="{n}"><bang-lane label="L"><bang-plan from="2017" to="2026" label="All"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-frame id="huge" at="4,0"><bang-roadmap id="h" from="-1000000000" to="1000000000"><bang-lane label="L"><bang-plan from="0" to="0" label="Zero"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-frame id="cols" at="5,0"><bang-columns><bang-card><bang-roadmap id="c" from="1" to="4"><bang-lane label="L"><bang-plan from="1" to="2" label="x"></bang-plan></bang-lane></bang-roadmap></bang-card><bang-stack><bang-roadmap id="s2" from="1" to="4"><bang-lane label="L"></bang-lane></bang-roadmap></bang-stack></bang-columns></bang-frame>
<bang-frame id="out" at="6,0"><bang-roadmap id="o" from="1" to="100"><bang-lane label="L"><bang-plan from="1" to="1" label="a"></bang-plan><bang-plan from="90" to="100" label="Far away"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-path>
  <bang-stop frame="empty"></bang-stop><bang-stop frame="lanes"></bang-stop><bang-stop frame="dense"></bang-stop><bang-stop frame="decade"></bang-stop>
  <bang-stop frame="huge"></bang-stop><bang-stop frame="huge" window="0"></bang-stop><bang-stop frame="cols"></bang-stop><bang-stop frame="out" window="1/5"></bang-stop>
</bang-path>`;
    const html = deckHtml(body);
    const { page } = await openHtml(html);
    const report = await ready(page);
    expect(report.failed).toEqual([]);
    expect(await drawnTicks(page, "e", "top")).toEqual(["Q1", "Q2", "Q3", "Q4"]);
    const counts = await page.evaluate(() => ({
      dense: document.getElementById("d")!.shadowRoot!.querySelectorAll(".slot").length,
      huge: document.getElementById("h")!.shadowRoot!.querySelectorAll(".tick").length,
      grows: ["c", "s2"].map((id) => document.getElementById(id)!.getBoundingClientRect().height > 200),
    }));
    expect(counts.dense).toBe(40);
    expect(counts.huge).toBeLessThan(40);
    expect(counts.grows).toEqual([true, true]);
    expect(report.warnings.filter((w) => w.includes("has to wrap") || w.includes("Plan 3"))).toEqual([]);
    await go(page, 7);
    const outside = await ready(page);
    expect(outside.warnings.filter((w) => w.includes('frame "out"'))).toEqual([]);

    const narrow = await openHtml(html, { viewport: { width: 320, height: 640 } });
    await ready(narrow.page);
    const scroll = await narrow.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(scroll).toBe(true);

    // The same stop on a track that narrows and widens: the ticks follow the width at once.
    const width = `
<bang-frame id="w" at="0,0"><bang-roadmap id="wr" from="1" to="30"><bang-lane label="L"><bang-plan from="3" to="9" label="x"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-path><bang-stop frame="w"></bang-stop></bang-path>`;
    const w = await openHtml(deckHtml(width));
    await ready(w.page);
    const setTrack = async (px: number) => {
      await w.page.evaluate(async (px) => {
        const r = document.getElementById("wr") as unknown as HTMLElement & { updateComplete: Promise<unknown> };
        const track = r.shadowRoot!.querySelector(".axis-track")!;
        const extra = r.clientWidth - track.clientWidth;
        r.style.flex = "none";
        r.style.width = `${px + extra}px`;
        await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        await r.updateComplete;
      }, px);
      return w.page.evaluate(() => {
        const r = document.getElementById("wr")!.shadowRoot!;
        return {
          track: r.querySelector(".axis-track")!.clientWidth,
          ticks: [...r.querySelectorAll(".tick.bottom:not(.off)")].map((t) => t.textContent!.trim()),
          read: [...r.querySelectorAll(".tick")].filter((t) => !t.hasAttribute("aria-hidden")).map((t) => t.textContent!.trim()),
          moving: r.getAnimations().length,
          row: (r.querySelector(".slot") as HTMLElement).dataset.top,
        };
      });
    };
    const wide = await setTrack(960);
    expect(wide.track).toBe(960);
    expect(wide.ticks).toEqual(["1", "4", "7", "10", "13", "16", "19", "22", "25", "28"]);
    expect(wide.read).toEqual(wide.ticks);
    const tight = await setTrack(288);
    expect(tight.ticks).toEqual(["1", "11", "21"]);
    expect(tight.read).toEqual(tight.ticks);
    expect(tight.moving).toBe(0);
    expect(tight.row).toBe(wide.row);
    const back = await setTrack(960);
    expect(back.ticks).toEqual(wide.ticks);
    expect(back.moving).toBe(0);
  });

  it("exposes named plans with dates and hides unopened and clipped content", async () => {
    const lanes = ["One", "Two", "Three", "Four"].map((n) => `<bang-lane label="${n}"><bang-plan from="2027-02" to="2027-03" label="${n} plan"></bang-plan></bang-lane>`).join("");
    const body = `
<bang-frame id="a" at="0,0">
  <bang-roadmap id="r" from="2027-01" to="2027-12">
    <bang-lane label="Product"><bang-plan from="2027-01" to="2027-03" label="Base"><bang-plan from="2027-01-01" to="2027-02-05" label="Design"></bang-plan></bang-plan><bang-plan from="2027-07" to="2027-12" label="Later"></bang-plan><bang-plan from="2027-04" to="2027-04" label="A label far too long to fit in its band"></bang-plan></bang-lane>
    <bang-lane label="Sales" data-step="1"><bang-plan from="2027-02" to="2027-03" label="Stepped"></bang-plan></bang-lane>
  </bang-roadmap>
</bang-frame>
<bang-frame id="cut" at="1,0"><bang-roadmap id="c" from="2027-01" to="2027-12" style="flex: none; height: 300px">${lanes}</bang-roadmap></bang-frame>
<bang-path><bang-stop frame="a" steps="0"></bang-stop><bang-stop frame="a" window="2027-Q1" steps="0"></bang-stop><bang-stop frame="cut"></bang-stop></bang-path>`;
    const { page } = await openHtml(deckHtml(body));
    await ready(page);
    const tree = () => page.locator("#r").ariaSnapshot();
    let snap = await tree();
    expect(snap).toContain("Base, 2027-01 – 2027-03");
    expect(snap).toContain("A label far too long to fit in its band, 2027-04");
    expect(snap).not.toContain("Design");
    expect(snap).not.toContain("Stepped");
    expect(snap).toContain("Q1");
    expect(snap).toContain("Q4");
    expect(snap).not.toContain("Jan");
    await go(page, 1);
    await ready(page);
    snap = await tree();
    expect(snap).toContain("Design, 2027-01-01 – 2027-02-05");
    expect(snap).not.toContain("Later");
    expect(snap).toContain("Jan");
    expect(snap).toContain("Mar");
    for (const gone of ["Q2", "Q3", "Q4", "Apr", "Dec"]) expect(snap).not.toContain(gone);
    const focusable = await page.evaluate(() => document.getElementById("r")!.shadowRoot!.querySelectorAll("a, button, [tabindex]").length);
    expect(focusable).toBe(0);

    await go(page, 2);
    await ready(page);
    const cut = await page.locator("#c").ariaSnapshot();
    expect(cut).toContain("Three plan");
    expect(cut).not.toContain("Four plan");
    expect(cut).toContain("Three");
    expect(cut).not.toContain("Four");
  });

  it("reveals a plan that an identical copy replaced", async () => {
    const body = `
<bang-frame id="a" at="0,0"><bang-roadmap id="r" from="2027-01" to="2027-12"><bang-lane label="Product">
  <bang-plan id="p" from="2027-01" to="2027-06" label="Base" data-step="1"></bang-plan>
</bang-lane></bang-roadmap></bang-frame>
<bang-path><bang-stop frame="a"></bang-stop></bang-path>`;
    const { page } = await openHtml(deckHtml(body));
    await ready(page);
    const hidden = () => page.evaluate(() => document.getElementById("r")!.shadowRoot!.querySelector(".slot")!.classList.contains("hidden"));
    expect(await hidden()).toBe(true);
    await page.evaluate(() => {
      const plan = document.getElementById("p")!;
      plan.replaceWith(plan.cloneNode(true));
    });
    await go(page, 0, 1);
    expect(await hidden()).toBe(false);
    await go(page, 0, 0);
    expect(await hidden()).toBe(true);
  });

  it("follows its width after it is taken out of the page and put back", async () => {
    const body = `
<bang-frame id="a" at="0,0"><bang-roadmap id="r" from="1" to="30"><bang-lane label="Product">
  <bang-plan from="1" to="9" label="Base"></bang-plan>
</bang-lane></bang-roadmap></bang-frame>
<bang-path><bang-stop frame="a"></bang-stop></bang-path>`;
    const { page } = await openHtml(deckHtml(body));
    await ready(page);
    const wide = await drawnTicks(page, "r", "bottom");
    await page.evaluate(async () => {
      const r = document.getElementById("r")!;
      const parent = r.parentElement!;
      const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      r.remove();
      await frame();
      parent.append(r);
      await frame();
      r.style.flex = "none";
      r.style.width = "500px";
    });
    await expect.poll(async () => (await drawnTicks(page, "r", "bottom")).length, { timeout: 3000 }).toBeLessThan(wide.length);
  });
});
