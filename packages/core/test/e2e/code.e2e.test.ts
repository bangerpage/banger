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

interface Report {
  ok: boolean;
  failed: { selector: string; tag: string; reason: string }[];
  warnings: string[];
}

const CODE = `const a = 1;
const b = 2;

const sum = a + b;
// done
console.log(sum);`;

const script = (code: string) => `<script type="text/plain">${code}</script>`;

function deckHtml(codeTag: string, root = 'theme="light"'): string {
  return `<bang-root ${root}>
  <bang-frame id="f" at="0,0">${codeTag}</bang-frame>
  <bang-path><bang-stop frame="f"></bang-stop></bang-path>
</bang-root>`;
}

async function open(
  body: string,
  opts: { query?: string; routes?: (page: Page) => Promise<unknown> } = {},
): Promise<Page> {
  const name = `code-${counter++}`;
  server.virtual.set(
    name,
    `<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body><script type="module" src="/dist/index.js"></script>${body}</body></html>`,
  );
  const d = await openDeck(browser, server, `virtual/${name}.html`, { query: opts.query ?? "mode=export", routes: opts.routes });
  opened.push(d);
  return d.page;
}

const ready = (page: Page, step: number | "last" = "last", stop = 0): Promise<Report> =>
  page.evaluate(
    async ({ stop, step }) => {
      const root = document.querySelector("bang-root") as unknown as { goto(s: number, t: number | "last"): Promise<void>; ready(): Promise<Report> };
      await root.goto(stop, step);
      return root.ready();
    },
    { stop, step },
  );

const lines = (page: Page, selector = "bang-code") =>
  page.evaluate(
    (sel) =>
      [...document.querySelector(sel)!.shadowRoot!.querySelectorAll<HTMLElement>(".line")].map((l) => ({
        state: l.dataset.state,
        mark: l.dataset.mark,
        gutter: l.dataset.gutter,
        opacity: getComputedStyle(l).opacity,
      })),
    selector,
  );

const states = async (page: Page, selector?: string) => (await lines(page, selector)).map((l) => l.state);

describe("bang-code", () => {
  it("AC-CSTEP-1 colors keyword and comment differently in light, dark and a custom theme, with no color codes in the styles", async () => {
    const colors = async (root: string, extra = "") => {
      const page = await open(
        `<bang-root ${root}>${extra}<bang-frame id="f" at="0,0"><bang-code syntax="typescript">${script("// c\nconst a = 1;")}</bang-code></bang-frame><bang-path><bang-stop frame="f"></bang-stop></bang-path></bang-root>`,
      );
      await ready(page);
      return page.evaluate(() => {
        const sr = document.querySelector("bang-code")!.shadowRoot!;
        const color = (kind: string) => getComputedStyle(sr.querySelector(`[data-t="${kind}"]`)!).color;
        const styles = (customElements.get("bang-code") as unknown as { styles: { cssText: string } }).styles.cssText;
        return { keyword: color("keyword"), comment: color("comment"), styles };
      });
    };
    const light = await colors('theme="light"');
    const dark = await colors('theme="dark"');
    const custom = await colors(
      'theme="custom"',
      '<bang-theme><script type="application/json">{ "paper": "#FFF7E0", "surface": "#FFFFFF", "ink": "#1A1A1A", "inkMuted": "#4A4A4A", "signal": "#FF5A1F" }</script></bang-theme>',
    );
    for (const c of [light, dark, custom]) expect(c.keyword).not.toBe(c.comment);
    expect(light.keyword).not.toBe(dark.keyword);
    expect(light.styles).toContain("data-t");
    expect(light.styles).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(light.styles).not.toContain("rgb(");
  });

  it("AC-CSTEP-2 moves through three stages, goes back and jumps, and the stop gets 3 steps", async () => {
    const page = await open(
      deckHtml(`<bang-code step="1" focus="1-2|4|6">${script(CODE)}</bang-code>`),
    );
    const steps = await page.evaluate(() => (document.querySelector("bang-root") as unknown as { getPath(): { steps: number }[] }).getPath()[0]!.steps);
    expect(steps).toBe(3);
    const at = async (step: number) => {
      await ready(page, step);
      return states(page);
    };
    expect(await at(0)).toEqual(["hidden", "hidden", "lit", "hidden", "lit", "hidden"]);
    expect(await at(1)).toEqual(["lit", "lit", "faded", "hidden", "faded", "hidden"]);
    expect(await at(2)).toEqual(["faded", "faded", "faded", "lit", "faded", "hidden"]);
    expect(await at(3)).toEqual(["faded", "faded", "faded", "faded", "faded", "lit"]);
    expect(await at(1)).toEqual(["lit", "lit", "faded", "hidden", "faded", "hidden"]);
    expect(await at(3)).toEqual(["faded", "faded", "faded", "faded", "faded", "lit"]);
    const faded = (await lines(page)).find((l) => l.state === "faded");
    expect(Number(faded?.opacity)).toBeCloseTo(0.5, 2);
  });

  it("AC-CSTEP-2 shows the last stage when step is left out", async () => {
    const page = await open(deckHtml(`<bang-code focus="1|2">${script(CODE)}</bang-code>`));
    const report = await ready(page);
    expect((await states(page)).slice(0, 2)).toEqual(["faded", "lit"]);
    expect(report.warnings.some((w) => w.includes("there is no step attribute"))).toBe(true);
  });

  it("AC-CSTEP-3 marks add and del, numbers the lines and copies only the code, blank lines included", async () => {
    const page = await open(deckHtml(`<bang-code numbers add="4" del="5">${script(CODE)}</bang-code>`));
    await ready(page);
    const l = await lines(page);
    expect(l[3]).toMatchObject({ mark: "add", gutter: "4 + " });
    expect(l[4]).toMatchObject({ mark: "del", gutter: "5 - " });
    expect(l[0]?.gutter).toBe("1   ");
    const copied = await page.evaluate(() => {
      const box = document.querySelector("bang-code")!.shadowRoot!.querySelector(".code")!;
      const range = document.createRange();
      range.selectNodeContents(box);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    });
    expect(copied.replace(/\n$/, "")).toBe(CODE);
  });

  it("AC-CSTEP-3 hides lines of later stages by default, fades them with pending fade, and never hides lines in no stage", async () => {
    const hide = await open(deckHtml(`<bang-code step="1" focus="1|2">${script(CODE)}</bang-code>`));
    await ready(hide, 0);
    expect((await states(hide)).slice(0, 3)).toEqual(["hidden", "hidden", "lit"]);
    await ready(hide, 1);
    expect((await states(hide)).slice(0, 3)).toEqual(["lit", "hidden", "faded"]);
    await ready(hide, 2);
    expect((await states(hide)).slice(0, 3)).toEqual(["faded", "lit", "faded"]);
    const fade = await open(deckHtml(`<bang-code step="1" focus="1|2" pending="fade">${script(CODE)}</bang-code>`));
    await ready(fade, 0);
    expect((await states(fade)).slice(0, 3)).toEqual(["faded", "faded", "lit"]);
    const show = await open(deckHtml(`<bang-code step="1" focus="1" pending="show">${script(CODE)}</bang-code>`));
    const report = await ready(show, 0);
    expect(report.warnings.some((w) => w.includes('pending="show"'))).toBe(true);
    expect((await states(show))[0]).toBe("hidden");
  });

  it("AC-CSTEP-4 warns about a wrong syntax, a bad focus and lang used as a syntax name, and draws text", async () => {
    const page = await open(
      deckHtml(
        `<bang-code id="a" syntax="cobol" focus="x|99" step="1">${script(CODE)}</bang-code>
         <bang-code id="b" lang="ts">${script("a")}</bang-code>
         <bang-code id="c" lang="ja">${script("a")}</bang-code>`,
        'theme="light" languages="ja en"',
      ),
    );
    const report = await ready(page);
    const w = report.warnings;
    expect(w.some((x) => x.includes('<bang-code syntax="cobol"> is not one of'))).toBe(true);
    expect(w.some((x) => x.includes('bang-code#a: focus "x" is not a line number'))).toBe(true);
    expect(w.some((x) => x.includes('bang-code#a: focus "99" is past the last line (6)'))).toBe(true);
    expect(w).toContain('bang-code#b: lang is the page language; write syntax="ts"');
    expect(w.some((x) => x.includes("bang-code#c: lang is"))).toBe(false);
    expect(w.every((x) => !x.startsWith("[banger]"))).toBe(true);
    const tokens = await page.evaluate(() => document.querySelector("#a")!.shadowRoot!.querySelectorAll("[data-t]").length);
    expect(tokens).toBe(0);
  });

  it("AC-CSTEP-4 does not warn when lang is one of the deck languages, and warns when the script is missing", async () => {
    const page = await open(
      deckHtml(`<bang-code id="a" lang="ts">${script("a")}</bang-code><bang-code id="b" lang="en"></bang-code>`, 'theme="light" languages="ts en"'),
    );
    const w = (await ready(page)).warnings;
    expect(w.some((x) => x.includes("lang is the page language"))).toBe(false);
    expect(w).toContain('bang-code#b: write the code in a <script type="text/plain"> child');
  });

  it("AC-CSTEP-4 keeps code that contains a script end tag in one piece", async () => {
    const page = await open(
      deckHtml(`<bang-code syntax="html">${script('<script>x()<\\/script>\n<p>ok</p>')}</bang-code>`),
    );
    await ready(page);
    const text = await page.evaluate(() => [...document.querySelector("bang-code")!.shadowRoot!.querySelectorAll(".line")].map((l) => l.textContent));
    expect(text).toEqual(["<script>x()</script>", "<p>ok</p>"]);
  });

  it("AC-CSTEP-5 waits for a delayed chunk and draws tokens when exporting", async () => {
    const page = await open(deckHtml(`<bang-code syntax="typescript">${script(CODE)}</bang-code>`), {
      routes: (p) =>
        p.route("**/dist/chunks/*", async (route) => {
          await new Promise((resolve) => setTimeout(resolve, 600));
          await route.continue();
        }),
    });
    const started = Date.now();
    const report = await ready(page);
    expect(report.ok).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(500);
    expect(await page.evaluate(() => document.querySelector("bang-code")!.shadowRoot!.querySelectorAll("[data-t]").length)).toBeGreaterThan(0);
  });

  it("AC-CSTEP-5 fails when the chunk cannot load, and does not load it for text", async () => {
    const failing = await open(deckHtml(`<bang-code syntax="typescript">${script(CODE)}</bang-code>`), {
      routes: (p) => p.route("**/dist/chunks/code-impl-*", (route) => route.abort()),
    });
    const report = await ready(failing);
    expect(report.ok).toBe(false);
    expect(report.failed.map((f) => f.tag)).toContain("bang-code");

    const requests: string[] = [];
    const text = await open(deckHtml(`<bang-code>${script(CODE)}</bang-code>`), {
      routes: async (p) => {
        p.on("request", (r) => requests.push(r.url()));
      },
    });
    const plain = await ready(text);
    expect(plain.ok).toBe(true);
    expect(requests.filter((u) => /code-impl|shiki/.test(u))).toEqual([]);
  });

  it("AC-CSTEP-6 warns about a line wider than the box and not about code that fits", async () => {
    const long = `const x = "${"a".repeat(300)}";`;
    const wide = await open(deckHtml(`<bang-code size="xs">${script(long)}</bang-code>`));
    const w = (await ready(wide)).warnings;
    expect(w.some((x) => /bang-code.*: line 1 is \d+px wider than the box/.test(x))).toBe(true);
    const fits = await open(deckHtml(`<bang-code>${script(CODE)}</bang-code>`));
    expect((await ready(fits)).warnings.some((x) => x.includes("wider than the box"))).toBe(false);
    const tall = await open(deckHtml(`<bang-code>${script(Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n"))}</bang-code>`));
    expect((await ready(tall)).warnings.some((x) => x.includes("the content does not fit inside the frame margins"))).toBe(true);
  });

  it("AC-CSTEP-7 counts only the shown language and warns when the siblings differ in number", async () => {
    const page = await open(
      deckHtml(
        `<bang-stack>
          <bang-code lang="ja" step="1" focus="1|2|3">${script("a\nb\nc")}</bang-code>
          <bang-code lang="en" step="1" focus="1|2">${script("a\nb\nc")}</bang-code>
        </bang-stack>`,
        'theme="light" languages="ja en"',
      ),
      { query: "mode=export&lang=en" },
    );
    const steps = await page.evaluate(() => (document.querySelector("bang-root") as unknown as { getPath(): { steps: number }[] }).getPath()[0]!.steps);
    expect(steps).toBe(2);

    const hiddenFails = await open(
      deckHtml(
        `<bang-stack>
          <bang-code lang="ja" syntax="typescript">${script("const a = 1;")}</bang-code>
          <bang-code lang="en">${script("const a = 1;")}</bang-code>
        </bang-stack>`,
        'theme="light" languages="ja en"',
      ),
      { query: "mode=export&lang=en", routes: (p) => p.route("**/dist/chunks/code-impl-*", (route) => route.abort()) },
    );
    const hiddenReport = await ready(hiddenFails);
    expect(hiddenReport.failed.map((f) => f.tag)).not.toContain("bang-code");

    const independent = await open(
      deckHtml(
        `<bang-stack>
          <bang-code lang="ja">${script("const a = 1;")}</bang-code>
          <bang-code lang="en" syntax="typescript">${script("const a = 1;")}</bang-code>
        </bang-stack>`,
        'theme="light" languages="ja en"',
      ),
      { query: "mode=export&lang=en" },
    );
    await ready(independent);
    const tokens = await independent.evaluate(() =>
      Array.from(document.querySelectorAll("bang-code")).map((e) => e.shadowRoot!.querySelectorAll("[data-t]").length),
    );
    expect(tokens[0]).toBe(0);
    expect(tokens[1]).toBeGreaterThan(0);

    const one = await open(
      deckHtml(`<bang-stack><bang-code lang="ja">${script("a")}</bang-code></bang-stack>`, 'theme="light" languages="ja en"'),
    );
    const w = (await ready(one)).warnings;
    expect(w.some((x) => x.includes("<bang-code> differs by language"))).toBe(true);
  });
});
