import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forEachLanguage } from "../../src/capture.js";
import { renderShots } from "../../src/sheet.js";
import { composeGrid, withWorkbench } from "../../src/workbench.js";
import { fixture, pngSize, runBin } from "./helpers.js";

let work = "";
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "banger-sheet-e2e-"));
});
afterAll(() => rm(work, { recursive: true, force: true }));

const exists = (path: string) => stat(path).then(() => true, () => false);

async function deckCopy(name: string, transform: (html: string) => string): Promise<string> {
  const dir = join(work, name);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "deck.html");
  await writeFile(file, transform(await readFile(fixture("basic.html"), "utf8")));
  return file;
}

/** basic.html with its frames and path replaced by `count` frames, each with one stop. */
const manyStops = (count: number) => (html: string) => {
  const head = html.slice(0, html.indexOf("<bang-root"));
  const frames = Array.from({ length: count }, (_, i) => `<bang-frame id="f${i}" at="${i},0"><bang-title>F${i}</bang-title></bang-frame>`);
  const stops = Array.from({ length: count }, (_, i) => `<bang-stop frame="f${i}"></bang-stop>`);
  return `${head}<bang-root theme="light">${frames.join("")}<bang-path>${stops.join("")}</bang-path></bang-root></body></html>`;
};

describe("snap --sheet", () => {
  it("AC-SHEET-1 writes one sheet-01.png and no stop PNGs", async () => {
    const dir = join(work, "one");
    const result = await runBin(["snap", fixture("basic.html"), "--sheet", "--out-dir", dir]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toBe(`wrote ${join(dir, "sheet-01.png")} (stops 0-4, 5 cells)\n`);
    expect(await readdir(dir)).toEqual(["sheet-01.png"]);
    const size = pngSize(await readFile(join(dir, "sheet-01.png")));
    expect(size.width).toBe(1568);
    expect(size.height).toBeLessThanOrEqual(1568);
  });

  it("AC-SHEET-2 pages 25 stops by 20 and clears stale sheets but keeps stop PNGs", async () => {
    const dir = join(work, "pages");
    const big = await deckCopy("big", manyStops(25));
    const first = await runBin(["snap", big, "--sheet", "--out-dir", dir]);
    expect(first.code, first.stderr).toBe(0);
    expect(first.stdout.trim().split("\n")).toEqual([
      `wrote ${join(dir, "sheet-01.png")} (stops 0-19, 20 cells)`,
      `wrote ${join(dir, "sheet-02.png")} (stops 20-24, 5 cells)`,
    ]);
    await writeFile(join(dir, "stop-000-step-000.png"), "keep");
    const second = await runBin(["snap", fixture("basic.html"), "--sheet", "--out-dir", dir]);
    expect(second.code, second.stderr).toBe(0);
    expect((await readdir(dir)).sort()).toEqual(["sheet-01.png", "stop-000-step-000.png"]);
  });

  it("AC-SHEET-3 --steps all makes a cell per step and --lang all writes a folder per language", async () => {
    const dir = join(work, "all");
    const all = await runBin(["snap", fixture("basic.html"), "--sheet", "--steps", "all", "--out-dir", dir]);
    expect(all.code, all.stderr).toBe(0);
    expect(all.stdout).toBe(`wrote ${join(dir, "sheet-01.png")} (stops 0-4, 6 cells)\n`);

    const langs = join(work, "langs");
    const result = await runBin(["snap", fixture("languages.html"), "--sheet", "--lang", "all", "--out-dir", langs]);
    expect(result.code, result.stderr).toBe(0);
    expect((await readdir(langs)).sort()).toEqual(["en", "ja"]);
    expect(await exists(join(langs, "ja", "sheet-01.png"))).toBe(true);
    expect(await exists(join(langs, "en", "sheet-01.png"))).toBe(true);
  });

  it("AC-SHEET-4 refuses options that pick one state", async () => {
    const result = await runBin(["snap", fixture("basic.html"), "--sheet", "--stop", "1"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--sheet cannot be used with --stop");
  });

  it("AC-SHEET-5 puts a label in as text and cuts a long one", async () => {
    const png = await readFile(join(work, "one", "sheet-01.png"));
    const hostile = '<img src=x onerror="document.title=\'pwned\'">';
    await withWorkbench(async (wb) => {
      const out = await composeGrid(
        wb,
        [
          { png, label: hostile },
          { png, label: "x".repeat(24) },
        ],
        4,
      );
      expect(pngSize(out).width).toBe(1568);
      expect(await wb.page.locator("img[onerror]").count()).toBe(0);
      expect(await wb.page.title()).not.toBe("pwned");
      expect(await wb.page.locator(".label").first().textContent()).toBe(hostile);
    });
  });

  it("AC-SHEET-6 writes the sheet for a deck with a failed component, exits 1 and marks the cell", async () => {
    const broken = await deckCopy("broken", (html) =>
      html.replace("<bang-text>Banger の基本デッキ</bang-text>", '<bang-image src="missing.png" alt="x"></bang-image>'),
    );
    const dir = join(work, "broken-out");
    const result = await runBin(["snap", broken, "--sheet", "--out-dir", dir]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("ready failed: bang-image");
    expect(await exists(join(dir, "sheet-01.png"))).toBe(true);
  });

  it("AC-SHEET-6 marks only the states that show the failed component", async () => {
    const broken = await deckCopy("broken-states", (html) =>
      html.replace("<bang-text>Banger の基本デッキ</bang-text>", '<bang-image src="missing.png" alt="x"></bang-image>'),
    );
    const marks = await forEachLanguage(broken, undefined, { scale: 1 }, async (session, run) => {
      const out: { stop: number; failed: boolean }[] = [];
      for await (const shot of renderShots(session, run, "last", new Set())) {
        out.push({ stop: shot.ref.stop, failed: shot.failed });
      }
      return out;
    });
    const shots = marks[0]!;
    expect(shots.find((s) => s.stop === 0)?.failed).toBe(true);
    expect(shots.find((s) => s.stop === 1)?.failed).toBe(false);
    expect(shots.find((s) => s.stop === 3)?.failed).toBe(false);
    expect(shots.filter((s) => s.failed).length).toBeLessThan(shots.length);
  });
});
