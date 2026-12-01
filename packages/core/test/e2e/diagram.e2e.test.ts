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

const FLOW = `flowchart LR
  A[Write] --> B[Check]
  B --> C[Publish]`;
const SEQUENCE = `sequenceDiagram
  Alice->>Bob: Hello
  Bob-->>Alice: Hi`;
const CLASS = `classDiagram
  class Animal {
    +String name
    +eat()
  }
  Animal <|-- Dog`;
const STATE = `stateDiagram-v2
  [*] --> Idle
  Idle --> Busy
  Busy --> [*]`;

const diagram = (text: string, attrs = "") => `<bang-diagram ${attrs}><script type="text/mermaid">${text}</script></bang-diagram>`;

function deckHtml(body: string, root = 'theme="light"', frame = ""): string {
  return `<bang-root ${root}>
  <bang-frame id="f" at="0,0" ${frame}>${body}</bang-frame>
  <bang-path><bang-stop frame="f"></bang-stop></bang-path>
</bang-root>`;
}

async function open(
  body: string,
  opts: { query?: string; runtime?: string; csp?: boolean; viewport?: { width: number; height: number }; init?: string } = {},
): Promise<{ page: Page; requests: string[] }> {
  const name = `diagram-${counter++}`;
  const csp = opts.csp
    ? `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data: blob:; connect-src 'self'">`
    : "";
  server.virtual.set(
    name,
    `<!doctype html><html><head><meta charset="utf-8">${csp}<title>t</title></head><body><script type="module" src="${opts.runtime ?? "/dist/index.js"}"></script>${body}</body></html>`,
  );
  const requests: string[] = [];
  const d = await openDeck(browser, server, `virtual/${name}.html`, {
    query: opts.query ?? "mode=export",
    viewport: opts.viewport,
    init: opts.init,
    routes: async (p) => {
      p.on("request", (r) => requests.push(r.url()));
      await p.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
    },
  });
  opened.push(d);
  return { page: d.page, requests };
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

const svgCount = (page: Page, selector = "bang-diagram") =>
  page.evaluate((sel) => document.querySelector(sel)?.shadowRoot?.querySelectorAll("svg").length ?? 0, selector);

const nodeStates = (page: Page, selector = "bang-diagram") =>
  page.evaluate(
    (sel) =>
      Object.fromEntries(
        [...document.querySelector(sel)!.shadowRoot!.querySelectorAll<SVGElement>("g.node[data-state]")].map((g) => [
          g.textContent!.trim(),
          g.getAttribute("data-state"),
        ]),
      ),
    selector,
  );

const edgeState = (page: Page, from: string, to: string) =>
  page.evaluate(
    ([a, b]) => {
      const path = [...document.querySelector("bang-diagram")!.shadowRoot!.querySelectorAll("path[id]")].find((p) => p.id.includes(`-L_${a}_${b}_`));
      return path?.getAttribute("data-state") ?? null;
    },
    [from, to],
  );

describe("bang-diagram", () => {
  for (const theme of ["light", "dark"]) {
    it(`AC-DIAG-1 draws four diagram types in the ${theme} theme with theme colors, without foreignObject, shrunk into the box`, async () => {
      const { page } = await open(
        deckHtml(
          `<bang-stack>${diagram(FLOW, 'id="d0"')}${diagram(SEQUENCE, 'id="d1"')}${diagram(CLASS, 'id="d2"')}${diagram(STATE, 'id="d3"')}</bang-stack>`,
          `theme="${theme}"`,
        ),
      );
      const report = await ready(page);
      expect(report.failed).toEqual([]);
      const facts = await page.evaluate(() => {
        const rgb = (hex: string) => {
          const n = parseInt(hex.slice(1), 16);
          return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
        };
        const channel = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        const lum = (css: string) => {
          const m = css.match(/[\d.]+/g)!.map(Number);
          return 0.2126 * channel(m[0]!) + 0.7152 * channel(m[1]!) + 0.0722 * channel(m[2]!);
        };
        const contrast = (a: string, b: string) => {
          const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
          return (hi! + 0.05) / (lo! + 0.05);
        };
        const host0 = document.querySelector<HTMLElement>("#d0")!;
        const style = getComputedStyle(host0);
        const token = (n: string) => style.getPropertyValue(`--bang-color-${n}`).trim();
        const paper = rgb(token("paper"));
        return Array.from(document.querySelectorAll<HTMLElement>("bang-diagram")).map((host) => {
          const svg = host.shadowRoot!.querySelector("svg")!;
          const hostBox = host.getBoundingClientRect();
          const box = svg.getBoundingClientRect();
          const viewBox = svg.viewBox.baseVal;
          let worst = Infinity;
          let dbg = "";
          for (const text of svg.querySelectorAll("text")) {
            const t = text.getBoundingClientRect();
            const cx = t.left + t.width / 2;
            const cy = t.top + t.height / 2;
            let ground = paper;
            let area = Infinity;
            for (const shape of svg.querySelectorAll("rect, path, polygon, ellipse, circle")) {
              const fill = getComputedStyle(shape).fill;
              if (!fill.startsWith("rgb")) continue;
              const r = shape.getBoundingClientRect();
              if (cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom && r.width * r.height < area && r.width * r.height > 0) {
                area = r.width * r.height;
                ground = fill;
              }
            }
            // A text's own fill can be a leftover of a shared class; the glyphs take the color of the tspan.
            const painted = text.querySelector("tspan") ?? text;
            const fill = getComputedStyle(painted).fill;
            const c = contrast(fill, ground);
            if (c < worst) {
              worst = c;
              dbg = `${host.id} ${text.textContent} fill=${fill} ground=${ground}`;
            }
          }
          const filled = [...svg.querySelectorAll("rect, polygon, path")].map((s) => getComputedStyle(s).fill);
          return {
            foreign: svg.querySelectorAll("foreignObject").length,
            usesSurface: filled.includes(rgb(token("surface"))),
            inkText: [...svg.querySelectorAll("text")].some((t) => getComputedStyle(t).fill === rgb(token("ink"))),
            font: getComputedStyle(svg.querySelector("text")!).fontFamily,
            sans: style.getPropertyValue("--bang-font-sans").trim().split(",")[0]!.replace(/["']/g, ""),
            inside: box.left >= hostBox.left - 1 && box.right <= hostBox.right + 1 && box.top >= hostBox.top - 1 && box.bottom <= hostBox.bottom + 1,
            enlarged: svg.getBoundingClientRect().width > viewBox.width + 1 && svg.clientWidth > viewBox.width + 1,
            worst,
            dbg,
            surface: token("surface"),
          };
        });
      });
      expect(facts).toHaveLength(4);
      for (const f of facts) {
        expect(f.foreign).toBe(0);
        expect(f.usesSurface).toBe(true);
        expect(f.inkText).toBe(true);
        expect(f.font).toContain(f.sans);
        expect(f.inside).toBe(true);
        expect(f.enlarged).toBe(false);
        expect(f.worst, f.dbg).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  it("AC-DIAG-1 uses different colors in the light and the dark theme", async () => {
    const fill = async (theme: string) => {
      const { page } = await open(deckHtml(diagram(FLOW), `theme="${theme}"`));
      await ready(page);
      return page.evaluate(() => getComputedStyle(document.querySelector("bang-diagram")!.shadowRoot!.querySelector("g.node rect")!).fill);
    };
    expect(await fill("light")).not.toBe(await fill("dark"));
  });

  it("AC-DIAG-2 does not run label HTML, keep links, open windows or fetch an image", async () => {
    const { page, requests } = await open(
      deckHtml(
        `<bang-stack>${diagram(`flowchart LR
  A["<img src=x onerror='window.__pwned=1'>"] --> B[Open]
  click B "https://example.com/linked" _blank`)}</bang-stack>`,
      ),
      { init: "window.__popups = 0; const open = window.open; window.open = (...a) => { window.__popups++; return null; };" },
    );
    const report = await ready(page);
    expect(report.failed).toEqual([]);
    const facts = await page.evaluate(() => {
      const sr = document.querySelector("bang-diagram")!.shadowRoot!;
      return {
        imgs: sr.querySelectorAll("img").length,
        anchors: sr.querySelectorAll("a").length,
        hrefs: sr.querySelectorAll("[href], [*|href]").length,
        pwned: (window as unknown as { __pwned?: number }).__pwned,
      };
    });
    expect(facts).toEqual({ imgs: 0, anchors: 0, hrefs: 0, pwned: undefined });
    const popup = page.waitForEvent("popup", { timeout: 500 }).then(() => true, () => false);
    await page.locator("bang-diagram").click();
    expect(await popup).toBe(false);
    expect(await page.evaluate(() => (window as unknown as { __popups: number }).__popups)).toBe(0);
    expect(requests.filter((u) => !u.startsWith(server.origin) && !u.startsWith("data:") && !/fonts\.(googleapis|gstatic)/.test(u))).toEqual([]);
  });

  it("AC-DIAG-2 rejects the img shape before any request and still draws the next diagram", async () => {
    const { page, requests } = await open(
      deckHtml(
        `<bang-stack>${diagram('flowchart LR\n  A@{ img: "https://example.com/x.png", label: "x" }', 'id="bad"')}${diagram(FLOW, 'id="good"')}</bang-stack>`,
      ),
    );
    const report = await ready(page);
    expect(report.failed.map((f) => f.selector)).toEqual(["bang-diagram#bad"]);
    expect(report.failed[0]!.reason).toMatch(/^mermaid: /);
    expect(requests.some((u) => u.includes("example.com"))).toBe(false);
    expect(await svgCount(page, "#good")).toBe(1);
    expect(
      await page.evaluate(
        () =>
          [...document.querySelectorAll("bang-diagram")].reduce(
            (n, el) => n + el.shadowRoot!.querySelectorAll("image[href^='http'], use[href^='http'], image[*|href^='http'], use[*|href^='http']").length,
            0,
          ),
      ),
    ).toBe(0);
  });

  it("AC-DIAG-3 fails a syntax error in one line, draws the next diagram, fails elk and leaves no scratch element", async () => {
    const { page } = await open(
      deckHtml(
        `<bang-stack>${diagram("flowchart LR\n  A --> \n  B ==>> C", 'id="bad"')}${diagram(FLOW, 'id="good"')}${diagram("---\nconfig:\n  layout: elk\n---\nflowchart LR\n  A --> B", 'id="elk"')}</bang-stack>`,
      ),
    );
    const report = await ready(page);
    expect(report.ok).toBe(false);
    const byId = Object.fromEntries(report.failed.map((f) => [f.selector, f]));
    expect(Object.keys(byId).sort()).toEqual(["bang-diagram#bad", "bang-diagram#elk"]);
    for (const f of report.failed) {
      expect(f.tag).toBe("bang-diagram");
      expect(f.reason).toMatch(/^mermaid: /);
      expect(f.reason).not.toContain("\n");
      expect(f.reason.length).toBeLessThanOrEqual(200);
    }
    expect(byId["bang-diagram#elk"]!.reason).toContain("elk layout is not included in this build");
    expect(await svgCount(page, "#good")).toBe(1);
    expect(await page.evaluate(() => document.querySelectorAll('[id^="dbang-diagram"], [id^="ibang-diagram"]').length)).toBe(0);
  });

  it("AC-DIAG-3 fails an empty diagram", async () => {
    const { page } = await open(deckHtml(diagram("  ")));
    const report = await ready(page);
    expect(report.failed[0]?.reason).toContain("write the diagram in a <script");
  });

  it("AC-DIAG-5 lights nodes, edges and labels by stage, with ids that hold underscores and hyphens", async () => {
    const text = `flowchart LR
  my_node-1[One] -->|go| B[Two]
  B --> C[Three]
  C --> D[Four]
  B --> E[Context]`;
    const { page } = await open(deckHtml(diagram(text, 'step="1" focus="my_node-1 B|C D"')));
    const steps = await page.evaluate(() => (document.querySelector("bang-root") as unknown as { getPath(): { steps: number }[] }).getPath()[0]!.steps);
    expect(steps).toBe(2);
    await ready(page, 0);
    expect(await nodeStates(page)).toEqual({ One: "hidden", Two: "hidden", Three: "hidden", Four: "hidden", Context: "lit" });
    await ready(page, 1);
    expect(await nodeStates(page)).toEqual({ One: "lit", Two: "lit", Three: "hidden", Four: "hidden", Context: "faded" });
    expect(await edgeState(page, "my_node-1", "B")).toBe("lit");
    expect(await edgeState(page, "B", "C")).toBe("hidden");
    expect(await edgeState(page, "B", "E")).toBe("faded");
    const label = await page.evaluate(() => document.querySelector("bang-diagram")!.shadowRoot!.querySelector('g.label[data-id^="L_my_node-1_B_"]')?.getAttribute("data-state"));
    expect(label).toBe("lit");
    await ready(page, 2);
    expect(await nodeStates(page)).toEqual({ One: "faded", Two: "faded", Three: "lit", Four: "lit", Context: "faded" });
    expect(await edgeState(page, "C", "D")).toBe("lit");
    await ready(page, 0);
    expect(await nodeStates(page)).toEqual({ One: "hidden", Two: "hidden", Three: "hidden", Four: "hidden", Context: "lit" });
    await ready(page, 2);
    expect(await nodeStates(page)).toEqual({ One: "faded", Two: "faded", Three: "lit", Four: "lit", Context: "faded" });
    expect(await edgeState(page, "C", "D")).toBe("lit");
    await ready(page, 1);
    expect(await nodeStates(page)).toEqual({ One: "lit", Two: "lit", Three: "hidden", Four: "hidden", Context: "faded" });
    const opacity = await page.evaluate(() => {
      const g = [...document.querySelector("bang-diagram")!.shadowRoot!.querySelectorAll("g.node")].find((n) => n.getAttribute("data-state") === "faded")!;
      return Number(getComputedStyle(g).opacity);
    });
    expect(opacity).toBeCloseTo(0.5, 2);
  });

  it("AC-DIAG-5 fades nodes that have not come with pending fade", async () => {
    const { page } = await open(deckHtml(diagram(FLOW, 'step="1" focus="A|B|C" pending="fade"')));
    await ready(page, 1);
    expect(await nodeStates(page)).toEqual({ Write: "lit", Check: "faded", Publish: "faded" });
  });

  it("AC-DIAG-5 warns for a non-flowchart, a state diagram and an unknown id, and shows the whole diagram", async () => {
    const { page } = await open(
      deckHtml(
        `<bang-stack>${diagram(STATE, 'id="s" step="1" focus="Idle"')}${diagram(SEQUENCE, 'id="q" focus="Alice"')}${diagram(FLOW, 'id="f" step="1" focus="A|Z"')}</bang-stack>`,
      ),
    );
    const w = (await ready(page)).warnings;
    expect(w.some((x) => x.includes("bang-diagram#s: focus works on flowcharts only"))).toBe(true);
    expect(w.some((x) => x.includes("bang-diagram#q: focus works on flowcharts only"))).toBe(true);
    expect(w.some((x) => x.includes('bang-diagram#f: focus names "Z"'))).toBe(true);
    expect(w.every((x) => !x.startsWith("[banger]"))).toBe(true);
    const states = await page.evaluate(() => document.querySelector("#s")!.shadowRoot!.querySelectorAll("[data-state]").length);
    expect(states).toBe(0);
  });

  it("AC-DIAG-6 warns about text that shrinks under 24px and not about a diagram that fits, wherever the camera or window is", async () => {
    const chain = `flowchart LR\n${Array.from({ length: 14 }, (_, i) => `  n${i}[Node ${i}] --> n${i + 1}[Node ${i + 1}]`).join("\n")}`;
    const warningOf = async (text: string, opts: Parameters<typeof open>[1] = {}, nested = false) => {
      const body = nested
        ? `<bang-root theme="light"><bang-frame id="whole" at="0,0" span="2,1"><bang-frame id="a" at="0,0"><bang-stack>${diagram(text)}</bang-stack></bang-frame><bang-frame id="b" at="1,0"></bang-frame></bang-frame><bang-path><bang-stop frame="whole"></bang-stop><bang-stop frame="a"></bang-stop></bang-path></bang-root>`
        : deckHtml(`<bang-stack>${diagram(text)}</bang-stack>`);
      const { page } = await open(body, opts);
      const report = await ready(page, "last", nested ? 0 : 0);
      return report.warnings.find((x) => x.includes("the diagram text is about"))?.replace(/^.*?: the diagram/, "the diagram") ?? null;
    };
    const small = await warningOf(chain);
    expect(small).toMatch(/^the diagram text is about \d+px on a 1920x1080 frame, under the 24px/);
    expect(await warningOf(FLOW)).toBeNull();
    expect(await warningOf(chain, { viewport: { width: 1280, height: 720 } })).toBe(small);
    expect(await warningOf(FLOW, { viewport: { width: 1280, height: 720 } })).toBeNull();
    expect(await warningOf(chain, {}, true)).toBe(small);
    expect(await warningOf(FLOW, {}, true)).toBeNull();
  });

  for (const runtime of ["/dist/index.js", "/dist/standalone.js"]) {
    it(`AC-DIAG-7 and 12 draw under a CSP without unsafe-eval from ${runtime}, with the elk stub only failing layout elk`, async () => {
      const { page, requests } = await open(
        deckHtml(
          `<bang-stack>${diagram(FLOW, 'id="flow"')}${diagram(STATE, 'id="state"')}${diagram(SEQUENCE, 'id="seq"')}${diagram("---\nconfig:\n  layout: elk\n---\nflowchart LR\n  A --> B", 'id="elk"')}</bang-stack>`,
        ),
        {
          runtime,
          csp: true,
          init: "window.__violations = []; document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(e.violatedDirective + ' ' + e.blockedURI));",
        },
      );
      const report = await ready(page);
      expect(report.failed.map((f) => f.selector)).toEqual(["bang-diagram#elk"]);
      expect(report.failed[0]!.reason).toContain("elk layout is not included in this build");
      for (const id of ["flow", "state", "seq"]) expect(await svgCount(page, `#${id}`), id).toBe(1);
      const violations = await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations);
      expect(violations).toEqual([]);
      expect(requests.filter((u) => !u.startsWith(server.origin) && !/fonts\.(googleapis|gstatic)/.test(u))).toEqual([]);
    });
  }

  it("AC-DIAG-8 counts only the shown language and warns when the siblings differ in number", async () => {
    const root = 'theme="light" languages="ja en"';
    const page = (
      await open(
        deckHtml(
          `<bang-stack>${diagram(FLOW, 'lang="ja" step="1" focus="A|B|C"')}${diagram(FLOW, 'lang="en" step="1" focus="A|B"')}</bang-stack>`,
          root,
        ),
        { query: "mode=export&lang=en" },
      )
    ).page;
    const steps = await page.evaluate(() => (document.querySelector("bang-root") as unknown as { getPath(): { steps: number }[] }).getPath()[0]!.steps);
    expect(steps).toBe(2);
    const one = await open(deckHtml(`<bang-stack>${diagram(FLOW, 'lang="ja"')}</bang-stack>`, root));
    const w = (await ready(one.page)).warnings;
    expect(w.some((x) => x.includes("<bang-diagram> differs by language"))).toBe(true);

    const hidden = await open(
      deckHtml(`<bang-stack>${diagram("flowchart LR\n  A --> \n  B ==>> C", 'lang="ja"')}${diagram(FLOW, 'lang="en"')}</bang-stack>`, root),
      { query: "mode=export&lang=en" },
    );
    expect((await ready(hidden.page)).failed.map((f) => f.tag)).not.toContain("bang-diagram");
  });

  it("AC-DIAG-11 stretches a diagram in a stack to the free space", async () => {
    const { page } = await open(deckHtml(`<bang-stack><bang-title>Flow</bang-title>${diagram(FLOW)}</bang-stack>`));
    await ready(page);
    const height = await page.evaluate(() => document.querySelector("bang-diagram")!.getBoundingClientRect().height);
    expect(height).toBeGreaterThan(300);
  });
});
