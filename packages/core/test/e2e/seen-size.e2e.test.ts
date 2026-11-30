import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, openDeck, serveCore, type CoreServer, type Deck } from "./helpers.js";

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

const HEAD = `<!doctype html><meta charset="utf-8"><title>t</title><script type="module" src="/dist/index.js"></script>`;

interface Diag {
  code: string;
  severity: "warning" | "info";
  message: string;
  frame: string;
  target?: { selector: string; count?: number };
  measured?: { fontPx: number; scale: number; seenPx: number; minPx: number };
  fixes: { kind: string; applicability: string; edits?: { target: string; attr: string; from: string; to: string }[]; predicted?: { seenPx: number } }[];
}
interface Report {
  ok: boolean;
  warnings: string[];
  diagnostics?: Diag[];
}

async function open(body: string, opts: { query?: string; viewport?: { width: number; height: number } } = {}): Promise<Page> {
  const name = `seen-${counter++}`;
  server.virtual.set(name, `${HEAD}${body}`);
  const d = await openDeck(browser, server, `virtual/${name}.html`, { query: opts.query ?? "mode=export", viewport: opts.viewport });
  opened.push(d);
  return d.page;
}

const ready = (page: Page, stop: number, step: number | "last" = "last"): Promise<Report> =>
  page.evaluate(
    async ({ stop, step }) => {
      const root = document.querySelector("bang-root") as unknown as { goto(s: number, t: number | "last"): Promise<void>; ready(): Promise<Report> };
      await root.goto(stop, step);
      return root.ready();
    },
    { stop, step },
  );

const seen = (r: Report, severity: "warning" | "info") => (r.diagnostics ?? []).filter((d) => d.code === "seen-size" && d.severity === severity);

/** A `span="4,3"` parent `p` (stop 0) whose children fill its cells, a child `left` (stop 1) and an overview (stop 2). */
function nested(parentBody: string, childBody = '<bang-title size="xl">Left</bang-title>', extraChildren = ""): string {
  return `<bang-root theme="light">
  <bang-frame id="p" span="4,3">
    ${parentBody}
    <bang-frame id="left" at="0,1" span="2,2">${childBody}</bang-frame>
    <bang-frame id="right" at="2,1" span="2,2"><bang-title size="xl">Right</bang-title></bang-frame>${extraChildren}
  </bang-frame>
  <bang-path><bang-stop frame="p"></bang-stop><bang-stop frame="left"></bang-stop><bang-stop overview></bang-stop></bang-path>
</bang-root>`;
}

describe("seen-size", () => {
  it("AC-SEEN-1 a size l heading in a span 4,3 parent reads at about 14.6px and warns; 2xl does not", async () => {
    const page = await open(nested('<bang-title id="head" size="l">Whole</bang-title>'));
    const report = await ready(page, 0);
    const [d] = seen(report, "warning");
    expect(d.target).toEqual({ selector: "bang-title#head", count: 1 });
    expect(d.measured?.seenPx).toBeGreaterThan(14.4);
    expect(d.measured?.seenPx).toBeLessThan(14.8);
    expect(d.measured?.minPx).toBe(24);
    expect(report.warnings).toContain(d.message);
    const [raise] = d.fixes;
    expect(raise).toMatchObject({ kind: "raise-size", applicability: "machine", edits: [{ target: "bang-title#head", attr: "size", from: "l", to: "2xl" }] });
    expect(raise.predicted?.seenPx).toBeGreaterThanOrEqual(24);

    const big = await open(nested('<bang-title id="head" size="2xl">Whole</bang-title>'));
    const bigReport = await ready(big, 0);
    expect(seen(bigReport, "warning")).toEqual([]);
    expect(bigReport.warnings).toEqual([]);
  });

  it("AC-SEEN-4 body text and free text are info and stay out of warnings", async () => {
    const page = await open(
      `<bang-root theme="light"><bang-frame id="p" span="4,3">
        <bang-title size="2xl">Whole</bang-title>
        <bang-text id="foot" size="s">Foot</bang-text>
        <bang-free id="fr"><div style="font-size:30px">Free</div></bang-free>
      </bang-frame><bang-path><bang-stop frame="p"></bang-stop></bang-path></bang-root>`,
    );
    const report = await ready(page, 0);
    expect(seen(report, "warning")).toEqual([]);
    const [info] = seen(report, "info");
    expect(info.severity).toBe("info");
    expect(info.target?.count).toBe(2);
    expect(report.warnings).toEqual([]);
  });

  it("AC-SEEN-5 titles and stat values are headings, stat labels and lists are not", async () => {
    const page = await open(
      nested(
        `<bang-title id="t" size="l">T</bang-title>
         <bang-stat id="s" value="12" label="members"></bang-stat>
         <bang-text id="x" size="s">text</bang-text>
         <bang-list id="l"><li>one</li></bang-list>`,
      ),
    );
    const report = await ready(page, 0);
    const [heading] = seen(report, "warning");
    expect(heading.target?.count).toBe(2);
    expect(heading.target?.selector).toBe("bang-title#t");
    const [other] = seen(report, "info");
    expect(other.target?.count).toBe(3);
    expect(other.target?.selector).not.toBe("bang-title#t");
    const edit = heading.fixes[0].edits ?? [];
    expect(edit.map((e) => e.target).sort()).toEqual(["bang-stat#s", "bang-title#t"]);
  });

  it("AC-SEEN-6 does not count text that is not visible, but counts show=near", async () => {
    const page = await open(
      `<bang-root theme="light" languages="en ja">
        <bang-frame id="p" span="4,3">
          <bang-title size="2xl">Whole</bang-title>
          <bang-text id="far" show="far" size="xs">far</bang-text>
          <bang-text id="step" data-step="2" size="xs">step</bang-text>
          <bang-text id="ja" lang="ja" size="xs">ja</bang-text>
          <svg width="400" height="100"><text id="svgt" font-size="10" y="50">svg</text></svg>
          <bang-text id="near" show="near" size="xs">near</bang-text>
          <bang-frame id="c" at="0,1" span="4,2"><bang-title size="xl">C</bang-title></bang-frame>
        </bang-frame>
        <bang-path><bang-stop frame="p" steps="2"></bang-stop></bang-path>
      </bang-root>`,
    );
    const report = await ready(page, 0, 0);
    const [info] = seen(report, "info");
    expect(info.target).toEqual({ selector: "bang-text#near", count: 1 });
  });

  it("AC-SEEN-6 does not count text outside a region stop", async () => {
    const page = await open(
      `<bang-root theme="light">
        <bang-frame id="a" span="2,1">
          <bang-text id="note" size="2xl">note</bang-text>
          <bang-free><div style="display:flex;justify-content:space-between;font-size:10px"><div id="in">in</div><div id="out">out</div></div></bang-free>
        </bang-frame>
        <bang-path><bang-stop frame="a" region="0,0,0.3,1"></bang-stop></bang-path>
      </bang-root>`,
    );
    expect(seen(await ready(page, 0), "info").map((d) => d.target?.count)).toEqual([1]);
  });

  it("AC-SEEN-6 does not count a neighbour that a focus stop dims", async () => {
    const page = await open(
      `<bang-root theme="light">
        <bang-frame id="a" span="2,1">
          <bang-text id="note" size="2xl">note</bang-text>
          <bang-text id="side" size="xs">side</bang-text>
        </bang-frame>
        <bang-path><bang-stop frame="a"></bang-stop><bang-stop frame="a" focus="note"></bang-stop></bang-path>
      </bang-root>`,
    );
    expect(seen(await ready(page, 0), "info")[0]?.target).toEqual({ selector: "bang-text#side", count: 1 });
    const focused = await ready(page, 1);
    expect(await page.evaluate(() => document.querySelector("#side")!.hasAttribute("data-bang-dim"))).toBe(true);
    expect(seen(focused, "info")).toEqual([]);
  });

  it("does not swallow an exception thrown while measuring", async () => {
    const page = await open(nested('<bang-title id="boom" size="l">Whole</bang-title>'));
    await page.evaluate(() => {
      const original = window.getComputedStyle.bind(window);
      window.getComputedStyle = ((el: Element, pseudo?: string | null) => {
        if (el.id === "boom") throw new Error("measure failed");
        return original(el, pseudo);
      }) as typeof window.getComputedStyle;
    });
    await expect(ready(page, 0)).rejects.toThrow(/measure failed/);
  });

  it("AC-SEEN-7 reports nothing on an overview stop or in overview mode", async () => {
    const page = await open(nested('<bang-title size="l">Whole</bang-title>'));
    expect((await ready(page, 2)).diagnostics).toEqual([]);
    await page.evaluate(async () => {
      const root = document.querySelector("bang-root") as unknown as { goto(s: number, t: string): Promise<void>; overview(on: boolean): Promise<boolean> };
      await root.goto(0, "last");
      await root.overview(true);
    });
    const report = await page.evaluate(() => (document.querySelector("bang-root") as unknown as { ready(): Promise<Report> }).ready());
    expect(report.diagnostics).toEqual([]);
  });

  it("AC-SEEN-8 counts a child's text at the child's stop, not at the parent's", async () => {
    const page = await open(nested('<bang-title size="2xl">Whole</bang-title>', '<bang-title size="xs">Tiny</bang-title>'));
    expect(seen(await ready(page, 0), "warning")).toEqual([]);
    const [d] = seen(await ready(page, 1), "warning");
    expect(d.frame).toBe('frame "left"');
    expect(d.measured?.seenPx).toBeGreaterThan(0);
    expect(d.measured?.seenPx).toBeLessThan(24);
  });

  it("AC-SEEN-9 follows transforms and reads the same at 1280x720 live", async () => {
    const scaled = await open(nested('<div style="transform:scale(2);transform-origin:0 0;width:300px"><bang-title size="l">Whole</bang-title></div>'));
    expect(seen(await ready(scaled, 0), "warning")).toEqual([]);

    const small = await open(nested('<bang-title id="head" size="l">Whole</bang-title>'));
    const exported = (await ready(small, 0)).diagnostics?.[0].measured?.seenPx ?? 0;
    const live = await open(nested('<bang-title id="head" size="l">Whole</bang-title>'), { query: "", viewport: { width: 1280, height: 720 } });
    const liveSeen = (await ready(live, 0)).diagnostics?.[0].measured?.seenPx ?? 0;
    expect(exported).toBeGreaterThan(0);
    expect(Math.abs(liveSeen - exported)).toBeLessThan(1);
  });

  it("AC-SEEN-14 flags 7 child frames", async () => {
    const kids = Array.from({ length: 7 }, (_, i) => `<bang-frame id="k${i}" at="${i % 4},${1 + Math.floor(i / 4)}"><bang-title size="xl">k</bang-title></bang-frame>`).join("");
    const page = await open(
      `<bang-root theme="light"><bang-frame id="p" span="4,3"><bang-title size="2xl">Whole</bang-title>${kids}</bang-frame><bang-path><bang-stop frame="p"></bang-stop></bang-path></bang-root>`,
    );
    const report = await ready(page, 0);
    const many = report.diagnostics?.find((d) => d.code === "too-many-children");
    expect(many).toMatchObject({ severity: "info", target: { count: 7 } });
    expect(report.warnings.join("\n")).not.toContain("child frames");
  });

  it("AC-SEEN-15 flags the uncovered cells below the top row", async () => {
    const page = await open(
      `<bang-root theme="light"><bang-frame id="p" span="3,3"><bang-title size="2xl">Whole</bang-title>
        <bang-frame id="a" at="0,1"><bang-title size="xl">a</bang-title></bang-frame>
        <bang-frame id="b" at="1,1"><bang-title size="xl">b</bang-title></bang-frame>
        <bang-frame id="c" at="2,1"><bang-title size="xl">c</bang-title></bang-frame>
      </bang-frame><bang-path><bang-stop frame="p"></bang-stop></bang-path></bang-root>`,
    );
    const report = await ready(page, 0);
    const empty = report.diagnostics?.find((d) => d.code === "empty-cells");
    expect(empty).toMatchObject({ severity: "info", target: { count: 3 } });
    expect(empty?.fixes[0].kind).toBe("reduce-span");
  });

  it("AC-SEEN-5 a frame with no problem has no diagnostics", async () => {
    const page = await open(nested('<bang-title size="2xl">Whole</bang-title>'));
    const report = await ready(page, 0);
    expect(report.diagnostics).toEqual([]);
  });

  it("escapes ids in selectors so they find the element", async () => {
    const page = await open(
      `<bang-root theme="light"><bang-frame id="p" span="4,3"><bang-title id="a.b" size="l">x</bang-title><bang-text id="1x" size="xs">y</bang-text></bang-frame><bang-path><bang-stop frame="p"></bang-stop></bang-path></bang-root>`,
    );
    const report = await ready(page, 0);
    const selectors = (report.diagnostics ?? []).flatMap((d) => [d.target?.selector, ...d.fixes.flatMap((f) => (f.edits ?? []).map((e) => e.target))]);
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) {
      expect(await page.evaluate((s) => document.querySelectorAll(s ?? "").length, selector)).toBe(1);
    }
  });
});
