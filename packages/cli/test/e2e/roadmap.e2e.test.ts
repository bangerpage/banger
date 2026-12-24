import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extractPdf, runBin, snapshotsMatch } from "./helpers.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../../../..");
const narrowFont = join(repoRoot, "packages/core/test/fixtures/virtual/fonts/narrow.woff2");
const runtime = join(repoRoot, "packages/core/dist/standalone.js");

let work = "";
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "banger-roadmap-"));
});
afterAll(() => rm(work, { recursive: true, force: true }));

/** A Node preload that holds back (or fails) narrow.woff2 in every page the CLI opens, written into the temporary folder. */
async function fontPreload(mode: "delay" | "fail"): Promise<string> {
  const require = createRequire(join(here, "../../package.json"));
  const playwright = pathToFileURL(join(dirname(require.resolve("playwright-core/package.json")), "index.mjs")).href;
  const file = join(work, `preload-${mode}.mjs`);
  await writeFile(
    file,
    `import { chromium } from ${JSON.stringify(playwright)};
const hold = async (route) => {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  ${mode === "fail" ? "await route.abort();" : "await route.continue();"}
};
const launch = chromium.launch.bind(chromium);
chromium.launch = async (options = {}) => {
  const browser = await launch(options);
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...args) => {
    const context = await newContext(...args);
    await context.route("**/narrow.woff2", hold);
    return context;
  };
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...args) => {
    const page = await newPage(...args);
    await page.route("**/narrow.woff2", hold);
    return page;
  };
  return browser;
};
`,
  );
  return file;
}

async function deck(name: string, body: string, head = ""): Promise<string> {
  const dir = join(work, name);
  await mkdir(dir, { recursive: true });
  await copyFile(runtime, join(dir, "standalone.js"));
  await copyFile(narrowFont, join(dir, "narrow.woff2"));
  const file = join(dir, "index.html");
  await writeFile(
    file,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${name}</title></head><body>
<script type="module" src="./standalone.js"></script>
<bang-root theme="custom">${head}${body}</bang-root></body></html>`,
  );
  return file;
}

const THEME = `<bang-theme><script type="application/json">${JSON.stringify({
  fontSans: '"Banger Test Narrow", sans-serif',
  fontFiles: [{ family: "Banger Test Narrow", src: "narrow.woff2", weight: [100, 900] }],
})}</script></bang-theme>`;

/** One band of ten units; the label only fits with the narrow font, whose letters are 0.2em wide. */
const bandDeck = (label: string) => `
<bang-frame id="a" at="0,0"><bang-roadmap from="1" to="10"><bang-lane label=""><bang-plan from="2" to="2" label="${label}"></bang-plan></bang-lane></bang-roadmap></bang-frame>
<bang-path><bang-stop frame="a"></bang-stop><bang-stop frame="a" window="1/5"></bang-stop></bang-path>`;

/** Reads a PNG in the browser: the band's box (the only ink-colored pixels; the lane has no name) and the light pixels inside it. */
async function bandPixels(png: Buffer): Promise<{ box: number[]; foreground: number }> {
  const { launchBrowser } = await import("../../src/browser.js");
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    return await page.evaluate(async (url) => {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const { data, width, height } = context.getImageData(0, 0, image.width, image.height);
      const at = (x: number, y: number) => {
        const i = (y * width + x) * 4;
        return [data[i], data[i + 1], data[i + 2]];
      };
      const dark = (c: number[]) => c[0] < 60 && c[1] < 60 && c[2] < 60;
      let [x0, y0, x1, y1] = [width, height, -1, -1];
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (!dark(at(x, y))) continue;
          x0 = Math.min(x0, x);
          y0 = Math.min(y0, y);
          x1 = Math.max(x1, x);
          y1 = Math.max(y1, y);
        }
      }
      let foreground = 0;
      for (let y = y0 + 10; y < y1 - 10; y++) {
        for (let x = x0 + 14; x < x1 - 14; x++) {
          const c = at(x, y);
          if (c[0] > 160 && c[1] > 160 && c[2] > 160) foreground++;
        }
      }
      return { box: [x0, y0, x1, y1], foreground };
    }, `data:image/png;base64,${png.toString("base64")}`);
  } finally {
    await browser.close();
  }
}

describe("roadmap", () => {
  it("renders the same fitted destination in snap and PDF", async () => {
    const delay = { NODE_OPTIONS: `--import ${await fontPreload("delay")}` };
    const fail = { NODE_OPTIONS: `--import ${await fontPreload("fail")}` };
    const labelled = await deck("labelled", bandDeck("ABCDEFGHIJ"), THEME);
    const bare = await deck("bare", bandDeck(""), THEME);

    const snap = async (file: string, env: Record<string, string>, out: string, extra: string[] = ["--stop", "0"]) => {
      const result = await runBin(["snap", file, ...extra, "--out", out], { env });
      return { result, png: await readFile(out).catch(() => Buffer.alloc(0)) };
    };
    const ok = await snap(labelled, delay, join(work, "ok.png"));
    expect(ok.result.code, ok.result.stderr).toBe(0);
    const none = await snap(bare, delay, join(work, "bare.png"));
    const failed = await snap(labelled, fail, join(work, "failed.png"));
    expect(failed.png.length).toBeGreaterThan(0);

    const okPixels = await bandPixels(ok.png);
    // The band sits in the second of ten units of the track, right of the name column.
    expect(okPixels.box[2] - okPixels.box[0]).toBeGreaterThan(100);
    expect(okPixels.box[0]).toBeGreaterThan(200);
    expect(okPixels.foreground).toBeGreaterThan(20);
    expect((await bandPixels(none.png)).foreground).toBe(0);
    expect((await bandPixels(failed.png)).foreground).toBe(0);

    // The same stop reached directly and through the stop before it draws the same picture.
    const directOut = join(work, "direct.png");
    const direct = await snap(labelled, delay, directOut, ["--stop", "1"]);
    expect(direct.result.code, direct.result.stderr).toBe(0);
    const allDir = join(work, "all");
    const all = await runBin(["snap", labelled, "--steps", "all", "--out-dir", allDir], { env: delay });
    expect(all.code, all.stderr).toBe(0);
    const same = await snapshotsMatch(direct.png, await readFile(join(allDir, "stop-001-step-000.png")));
    expect(same.match, `${same.differing} of ${same.total} pixels differ`).toBe(true);

    const pdf = join(work, "labelled.pdf");
    const exported = await runBin(["export", labelled, "--pdf", "--out", pdf], { env: delay });
    expect(exported.code, exported.stderr).toBe(0);
    const info = await extractPdf(pdf);
    expect(info.texts[0]).toContain("ABCDEFGHIJ");
  });

  it("checks and snaps decks with non-rendered stepped plans", async () => {
    const chart = `<bang-chart><script type="application/json">{ "series": [ broken </script></bang-chart>`;
    const body = `
<bang-frame id="a" at="0,0">
  <bang-roadmap from="1" to="8">
    <span data-step="1001">loose</span>
    <bang-lane label="L">
      <bang-plan from="9" to="10" label="Outside" data-step="1001"></bang-plan>
      <bang-plan from="1" to="3" label="Top" data-step="2">
        <span data-step="1001">inside</span>
        ${chart}
        <bang-plan from="1" to="2" label="Detail"><bang-plan from="1" to="1" label="Too deep" data-step="1001"><span data-step="1001">x</span></bang-plan></bang-plan>
      </bang-plan>
    </bang-lane>
  </bang-roadmap>
</bang-frame>
<bang-path><bang-stop frame="a"></bang-stop></bang-path>`;
    const file = await deck("skipped", body);
    const checked = await runBin(["check", file, "--json"]);
    const result = JSON.parse(checked.stdout) as { warnings: string[]; failed: string[] };
    expect(result.failed).toEqual([]);
    expect(checked.code).toBe(1);
    expect(result.warnings.join("\n")).toContain("too deep");
    expect(result.warnings.join("\n")).toContain("<span> inside a bang-roadmap is not drawn");
    expect(result.warnings.join("\n")).not.toMatch(/needs \d+ steps/);

    const dir = join(work, "skipped-snap");
    const snapped = await runBin(["snap", file, "--steps", "all", "--out-dir", dir]);
    expect(snapped.stderr).not.toContain("steps");
    expect((await readdir(dir)).filter((n) => n.endsWith(".png")).sort()).toEqual([
      "stop-000-step-000.png",
      "stop-000-step-001.png",
      "stop-000-step-002.png",
    ]);

    // The same broken chart where a frame draws it fails the deck.
    const drawn = await deck("drawn-chart", `<bang-frame id="a" at="0,0">${chart}</bang-frame><bang-path><bang-stop frame="a"></bang-stop></bang-path>`);
    const control = JSON.parse((await runBin(["check", drawn, "--json"])).stdout) as { failed: string[] };
    expect(control.failed.join("\n")).toContain("bang-chart");
  });
});
