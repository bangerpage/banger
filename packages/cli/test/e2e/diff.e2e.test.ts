import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DiffItem, DiffReport } from "../../src/diff.js";
import { compareImages, DIFF_MIN_CLUSTER, DIFF_TOLERANCE_FOLDER, withWorkbench } from "../../src/workbench.js";
import { fixture, pngSize, runBin } from "./helpers.js";

let work = "";
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "banger-diff-e2e-"));
});
afterAll(() => rm(work, { recursive: true, force: true }));

const exists = (path: string) => stat(path).then(() => true, () => false);

// Local fonts only. The Google Fonts files behind one URL are not byte-identical from one fetch to the next (the same
// face comes back under two different PostScript names), so two separate snaps of the same deck, or a snap against a
// folder baseline, differ by glyph rasterization on web fonts alone. A folder baseline cannot be rendered again to rule that out.
const LOCAL_FONTS = ":root,bang-root{--bang-font-sans:sans-serif !important;--bang-font-display:sans-serif !important;--bang-font-mono:monospace !important}";
const withLocalFonts = (html: string) => html.replace("</head>", `<style>${LOCAL_FONTS}</style></head>`);

/** A transformed copy of a fixture in its own directory, rendered with local fonts. */
async function deckCopy(name: string, transform: (html: string) => string = (html) => html, source = "basic.html"): Promise<string> {
  const dir = join(work, name);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "deck.html");
  await writeFile(file, withLocalFonts(transform(await readFile(fixture(source), "utf8"))));
  return file;
}

async function diffJson(args: string[]): Promise<{ code: number; stderr: string; stdout: string; report: DiffReport }> {
  const result = await runBin(["snap", ...args, "--json"]);
  return { ...result, report: result.stdout.startsWith("{") ? (JSON.parse(result.stdout) as DiffReport) : (undefined as never) };
}

const statuses = (items: DiffItem[]) => items.map((item) => `${item.after?.index ?? "-"}:${item.status}`);
const changedStops = (report: DiffReport) => report.items.filter((i) => i.status === "changed").map((i) => i.after!.index);
const oneChar = (html: string) => html.replace("キャンバスを動く", "キャンバスを動こ");
const period = (html: string) => html.replace("Banger の基本デッキ", "Banger の基本デッキ。");
const textColor = (color: string) => (html: string) =>
  html.replace("</head>", `<style>bang-text,bang-title,bang-list{color:${color} !important}</style></head>`);
const paper = (color: string) => (html: string) =>
  html.replace("</head>", `<style>:root,bang-root{--bang-color-paper:${color} !important}</style></head>`);
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" }).toString();

describe("snap --diff", () => {
  it("AC-DIFF-1 an identical deck has no changes against an HTML file, git:HEAD and a snap folder", async () => {
    const current = await deckCopy("same-current");
    const other = await deckCopy("same-other");
    const out = join(work, "same-out");
    const byHtml = await diffJson([current, "--diff", other, "--out-dir", out]);
    expect(byHtml.code, byHtml.stderr).toBe(0);
    expect(byHtml.report.summary).toEqual({ changed: 0, added: 0, removed: 0, unchanged: 5 });
    expect(await exists(join(out, "diff-01.png"))).toBe(false);

    const repo = join(work, "same-repo");
    await mkdir(repo, { recursive: true });
    git(repo, "init", "-q");
    await writeFile(join(repo, "deck.html"), await readFile(current, "utf8"));
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
    const byGit = await diffJson([join(repo, "deck.html"), "--diff", "git:HEAD", "--out-dir", out]);
    expect(byGit.code, byGit.stderr).toBe(0);
    expect(byGit.report.summary).toEqual({ changed: 0, added: 0, removed: 0, unchanged: 5 });

    const folder = join(work, "same-folder");
    expect((await runBin(["snap", other, "--out-dir", folder])).code).toBe(0);
    const byFolder = await diffJson([current, "--diff", folder, "--out-dir", out]);
    expect(byFolder.code, byFolder.stderr).toBe(0);
    expect(byFolder.report.summary).toEqual({ changed: 0, added: 0, removed: 0, unchanged: 5 });
    expect(byFolder.report.matchedBy).toBe("index");
  }, 120_000);

  it("AC-DIFF-2 and AC-DIFF-13 find a one-character and a one-period change against an HTML file and a snap folder", async () => {
    const before = await deckCopy("char-before");
    const folder = join(work, "char-folder");
    expect((await runBin(["snap", before, "--out-dir", folder])).code).toBe(0);

    const edited = await deckCopy("char-after", oneChar);
    const out = join(work, "char-out");
    const byHtml = await diffJson([edited, "--diff", before, "--out-dir", out]);
    expect(byHtml.code, byHtml.stderr).toBe(0);
    expect(changedStops(byHtml.report), JSON.stringify(byHtml.report.items)).toEqual([1, 2, 4]);
    for (const item of byHtml.report.items.filter((i) => i.status === "changed")) {
      expect(item.diffPixels).toBeGreaterThanOrEqual(DIFF_MIN_CLUSTER);
      expect(item.bbox!.width).toBeGreaterThan(0);
      expect(item.bbox!.height).toBeGreaterThan(0);
      expect(item.bbox!.x + item.bbox!.width).toBeLessThanOrEqual(1920);
      expect(item.bbox!.y + item.bbox!.height).toBeLessThanOrEqual(1080);
    }
    for (const item of byHtml.report.items.filter((i) => i.status === "unchanged")) expect(item.diffPixels).toBe(0);

    const text = await runBin(["snap", edited, "--diff", before, "--out-dir", out]);
    expect(text.stdout).not.toContain("note:");
    expect(text.stdout).toMatch(/^changed: stop 1 "points" step last {2}\d+\.\d\d% \(x \d+-\d+, y \d+-\d+\)$/m);
    expect(text.stdout.trim().split("\n").at(-1)).toBe("3 changed, 0 added, 0 removed, 2 unchanged");

    const byFolder = await runBin(["snap", edited, "--diff", folder, "--out-dir", out]);
    const lines = byFolder.stdout.trim().split("\n");
    expect(lines.at(-2)).toBe("note: matched by stop index; inserted or removed stops make later stops look changed");
    expect(lines.at(-1)).toBe("3 changed, 0 added, 0 removed, 2 unchanged");
    const folderJson = await diffJson([edited, "--diff", folder, "--out-dir", out]);
    expect(changedStops(folderJson.report)).toEqual([1, 2, 4]);
    expect(folderJson.stdout).not.toContain("note:");

    const dotted = await diffJson([await deckCopy("dot-after", period), "--diff", before, "--out-dir", out]);
    expect(changedStops(dotted.report)).toEqual([0, 4]);
    const dottedFolder = await diffJson([await deckCopy("dot-folder-after", period), "--diff", folder, "--out-dir", out]);
    expect(changedStops(dottedFolder.report), JSON.stringify(dottedFolder.report.items)).toEqual([0, 4]);
  }, 180_000);

  it("AC-DIFF-3 a frame inserted after the first stop is added; the later stops keep their match", async () => {
    const before = await deckCopy("insert-before");
    const inserted = await deckCopy("insert-after", (html) =>
      html
        .replace("<bang-path>", '<bang-frame id="extra" at="3,0"><bang-text>追加</bang-text></bang-frame><bang-path>')
        .replace('<bang-stop frame="intro"><bang-notes>導入</bang-notes></bang-stop>', '<bang-stop frame="intro"><bang-notes>導入</bang-notes></bang-stop>\n<bang-stop frame="extra"><bang-notes>追加</bang-notes></bang-stop>'),
    );
    const out = join(work, "insert-out");
    const byHtml = await diffJson([inserted, "--diff", before, "--out-dir", out]);
    expect(byHtml.code, byHtml.stderr).toBe(0);
    expect(byHtml.report.summary).toEqual({ changed: 1, added: 1, removed: 0, unchanged: 4 });
    expect(statuses(byHtml.report.items)).toEqual(["0:unchanged", "1:added", "2:unchanged", "3:unchanged", "4:unchanged", "5:changed"]);
    expect(byHtml.report.items.filter((i) => i.before).map((i) => i.after!.index - i.before!.index)).toEqual([0, 1, 1, 1, 1]);

    const folder = join(work, "insert-folder");
    expect((await runBin(["snap", before, "--out-dir", folder])).code).toBe(0);
    const byFolder = await diffJson([inserted, "--diff", folder, "--out-dir", out]);
    expect(byFolder.report.matchedBy).toBe("index");
    expect(byFolder.report.summary.added).toBe(1);
    expect(byFolder.report.summary.removed).toBe(0);
  }, 120_000);

  it("AC-DIFF-4 refuses a baseline that cannot be read", async () => {
    const deck = fixture("basic.html");
    const missing = await runBin(["snap", deck, "--diff", join(work, "nowhere")]);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("git:<rev>");
    expect((await runBin(["snap", deck, "--diff", "git:"])).code).toBe(2);
    expect((await runBin(["snap", deck, "--diff", "git:--output=x"])).code).toBe(2);

    const repo = join(work, "refuse-repo");
    await mkdir(repo, { recursive: true });
    git(repo, "init", "-q");
    await writeFile(join(repo, "a.html"), await readFile(deck, "utf8"));
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
    const unknown = await runBin(["snap", join(repo, "a.html"), "--diff", "git:nope"]);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain("unknown git revision");
    await writeFile(join(repo, "b.html"), await readFile(deck, "utf8"));
    const absent = await runBin(["snap", join(repo, "b.html"), "--diff", "git:HEAD"]);
    expect(absent.code).toBe(2);
    expect(absent.stderr).toContain("does not exist at HEAD");
  }, 60_000);

  it("AC-DIFF-5 exits 0 on a difference, orders the JSON keys and exits 1 on a failed current deck", async () => {
    const before = await deckCopy("json-before");
    const edited = await deckCopy("json-after", oneChar);
    const out = join(work, "json-out");
    const result = await diffJson([edited, "--diff", before, "--out-dir", out]);
    expect(result.code).toBe(0);
    expect(Object.keys(result.report)).toEqual(["items", "summary", "matchedBy", "failed", "images", "baselineFailed", "baselineMissingLanguages"]);
    expect(Object.keys(result.report.items.find((i) => i.status === "changed")!)).toEqual([
      "key",
      "status",
      "frame",
      "before",
      "after",
      "diffPixels",
      "diffRatio",
      "bbox",
    ]);
    expect(result.report.images).toEqual([join(out, "diff-01.png")]);

    const broken = await deckCopy("json-broken", (html) =>
      html.replace("<bang-text>Banger の基本デッキ</bang-text>", '<bang-image src="missing.png" alt="x"></bang-image>'),
    );
    const failed = await diffJson([broken, "--diff", before, "--out-dir", out]);
    expect(failed.code).toBe(1);
    expect(failed.report.failed.length).toBeGreaterThan(0);
    expect(failed.stderr).toContain("ready failed: bang-image");

    const baselineBroken = await diffJson([before, "--diff", broken, "--out-dir", out]);
    expect(baselineBroken.code, baselineBroken.stderr).toBe(0);
    expect(baselineBroken.report.baselineFailed).toBeGreaterThan(0);
    expect(baselineBroken.stderr).toMatch(/the baseline had \d+ ready failure\(s\)/);
  }, 120_000);

  it("AC-DIFF-6 pages the changed stops four at a time and removes stale pages, keeping stop PNGs", async () => {
    const before = await deckCopy("pages-before");
    const dark = await deckCopy("pages-after", (html) => html.replace('theme="light"', 'theme="dark"'));
    const out = join(work, "pages-out");
    await mkdir(out, { recursive: true });
    await writeFile(join(out, "stop-000-step-000.png"), "keep");
    const result = await diffJson([dark, "--diff", before, "--out-dir", out]);
    expect(result.report.summary.changed).toBe(5);
    expect((await readdir(out)).sort()).toEqual(["diff-01.png", "diff-02.png", "stop-000-step-000.png"]);
    expect(result.report.images).toEqual([join(out, "diff-01.png"), join(out, "diff-02.png")]);
    const first = pngSize(await readFile(join(out, "diff-01.png")));
    expect(first.width).toBe(1568);
    const text = await runBin(["snap", dark, "--diff", before, "--out-dir", out]);
    expect(text.stdout).toContain(`wrote ${join(out, "diff-01.png")} (stops 0, 1, 2, 3)`);
    expect(text.stdout).toContain(`wrote ${join(out, "diff-02.png")} (stops 4)`);

    const same = await runBin(["snap", before, "--diff", before, "--out-dir", out]);
    expect(same.code).toBe(0);
    expect((await readdir(out)).sort()).toEqual(["stop-000-step-000.png"]);
    expect(same.stdout.trim().split("\n").at(-1)).toBe("0 changed, 0 added, 0 removed, 5 unchanged (identical)");
  }, 120_000);

  it("AC-DIFF-7 compares each language and reports a language the baseline lacks", async () => {
    const before = await deckCopy("lang-before", (html) => html, "languages.html");
    const edited = await deckCopy("lang-after", (html) => html.replace("Travel across a canvas", "Travel across a board"), "languages.html");
    const out = join(work, "lang-out");
    const result = await diffJson([edited, "--diff", before, "--lang", "all", "--out-dir", out]);
    expect(result.code, result.stderr).toBe(0);
    const changed = result.report.items.filter((i) => i.status === "changed");
    expect(changed.length).toBeGreaterThan(0);
    expect(new Set(changed.map((i) => i.language)), JSON.stringify(changed)).toEqual(new Set(["en"]));
    expect(await exists(join(out, "en", "diff-01.png"))).toBe(true);
    expect(await exists(join(out, "ja", "diff-01.png"))).toBe(false);

    const jaOnly = join(work, "lang-ja-folder");
    expect((await runBin(["snap", before, "--lang", "ja", "--out-dir", jaOnly])).code).toBe(0);
    const missing = await diffJson([before, "--diff", jaOnly, "--lang", "all", "--out-dir", out]);
    expect(missing.code).toBe(1);
    expect(missing.report.baselineMissingLanguages).toEqual(["en"]);
    expect(missing.stderr).toContain("the baseline has no language en");
    expect(missing.report.items.filter((i) => i.language === "ja").every((i) => i.status === "unchanged")).toBe(true);
    expect(missing.report.items.filter((i) => i.language === "en").every((i) => i.status === "added")).toBe(true);
  }, 180_000);

  it("AC-DIFF-7 reads a flat folder as its language even when sheets sit in the language folders", async () => {
    const deck = await deckCopy("flat-deck", (html) => html, "languages.html");
    const folder = join(work, "flat-folder");
    expect((await runBin(["snap", deck, "--lang", "en", "--out-dir", folder])).code).toBe(0);
    expect((await runBin(["snap", deck, "--sheet", "--lang", "all", "--out-dir", folder])).code).toBe(0);
    expect(await exists(join(folder, "en", "sheet-01.png"))).toBe(true);
    const result = await diffJson([deck, "--diff", folder, "--lang", "en", "--out-dir", join(work, "flat-out")]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.report.summary.added).toBe(0);
    expect(result.report.summary.unchanged).toBe(3);

    expect((await runBin(["snap", deck, "--lang", "all", "--out-dir", folder])).code).toBe(0);
    const shadowed = await diffJson([deck, "--diff", folder, "--lang", "en", "--out-dir", join(work, "flat-out")]);
    expect(shadowed.code, shadowed.stderr).toBe(0);
    expect(shadowed.stderr).toContain("has stop PNGs both in");
  }, 180_000);

  it("AC-DIFF-8 refuses a folder of the wrong size, a file that is not a PNG and a folder without stop PNGs", async () => {
    const deck = fixture("basic.html");
    const big = join(work, "big-folder");
    expect((await runBin(["snap", deck, "--scale", "2", "--out-dir", big])).code).toBe(0);
    const scaled = await runBin(["snap", deck, "--diff", big, "--out-dir", join(work, "big-out")]);
    expect(scaled.code).toBe(1);
    expect(scaled.stderr).toContain("--scale 2");

    const fake = join(work, "fake-folder");
    await mkdir(fake, { recursive: true });
    await writeFile(join(fake, "stop-000-step-000.png"), "not a png at all, but long enough to hold a header");
    expect((await runBin(["snap", deck, "--diff", fake, "--out-dir", join(work, "fake-out")])).code).toBe(2);

    const empty = join(work, "empty-folder");
    await mkdir(empty, { recursive: true });
    const none = await runBin(["snap", deck, "--diff", empty, "--out-dir", join(work, "empty-out")]);
    expect(none.code).toBe(2);
    expect(none.stderr).toContain("no stop-NNN-step-MMM.png files");
  }, 120_000);

  it("AC-DIFF-11 sees a text or background colour change against an HTML file but not against a snap folder", async () => {
    const grey = await deckCopy("color-before", textColor("#777"));
    const dark = await deckCopy("color-after", textColor("#555"));
    const out = join(work, "color-out");
    const text = await diffJson([dark, "--diff", grey, "--out-dir", out]);
    expect(changedStops(text.report)).toEqual([0, 1, 2, 4]);

    const white = await deckCopy("paper-before", paper("#fff"));
    const off = await deckCopy("paper-after", paper("#f4f4f4"));
    const background = await diffJson([off, "--diff", white, "--out-dir", out]);
    expect(changedStops(background.report)).toEqual([0, 1, 2, 3, 4]);

    const greyFolder = join(work, "color-grey-folder");
    expect((await runBin(["snap", grey, "--out-dir", greyFolder])).code).toBe(0);
    const whiteFolder = join(work, "color-white-folder");
    expect((await runBin(["snap", white, "--out-dir", whiteFolder])).code).toBe(0);
    for (const [deck, folder] of [
      [dark, greyFolder],
      [off, whiteFolder],
    ] as const) {
      const result = await runBin(["snap", deck, "--diff", folder, "--out-dir", out]);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout.trim().split("\n").at(-1)).toBe("0 changed, 0 added, 0 removed, 5 unchanged (identical)");
    }
  }, 240_000);

  it("AC-DIFF-12 does not count a few scattered pixels as a change", async () => {
    await withWorkbench(async (wb) => {
      const make = async (pixels: Array<[number, number]>) => {
        await wb.page.setContent("<canvas id=c></canvas>");
        const data = await wb.page.evaluate((list) => {
          const canvas = document.getElementById("c") as HTMLCanvasElement;
          canvas.width = 1920;
          canvas.height = 1080;
          const ctx = canvas.getContext("2d")!;
          ctx.fillStyle = "#808080";
          ctx.fillRect(0, 0, 1920, 1080);
          ctx.fillStyle = "#fcfcfc";
          for (const [x, y] of list) ctx.fillRect(x, y, 1, 1);
          return canvas.toDataURL("image/png");
        }, pixels);
        return Buffer.from(data.split(",")[1]!, "base64");
      };
      const base = await make([]);
      const scattered = await make([
        [100, 100],
        [900, 500],
      ]);
      const joined = await make([
        [200, 200],
        [201, 200],
        [202, 200],
        [200, 201],
        [201, 201],
        [202, 201],
      ]);
      const tolerance = DIFF_TOLERANCE_FOLDER;
      expect(await compareImages(wb, base, scattered, { tolerance, minCluster: DIFF_MIN_CLUSTER })).toMatchObject({ differing: 0, bbox: null });
      expect((await compareImages(wb, base, joined, { tolerance, minCluster: DIFF_MIN_CLUSTER })).differing).toBe(6);
      expect((await compareImages(wb, base, scattered, { tolerance, minCluster: 1 })).differing).toBe(2);
    });
  }, 60_000);
});
