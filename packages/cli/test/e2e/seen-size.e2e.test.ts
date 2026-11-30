import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, runBin } from "./helpers.js";

let work = "";
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "banger-seen-e2e-"));
});
afterAll(() => rm(work, { recursive: true, force: true }));

/** A copy of seen-size.html in its own directory, optionally transformed. */
async function deckCopy(name: string, transform: (html: string) => string = (html) => html): Promise<string> {
  const dir = join(work, name);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "seen-size.html");
  await writeFile(file, transform(await readFile(fixture("seen-size.html"), "utf8")));
  return file;
}

interface Json {
  ok: boolean;
  stops: number;
  warnings: string[];
  failed: string[];
  notes: string[];
  diagnostics?: {
    code: string;
    severity: string;
    message: string;
    lang?: string;
    stop: { index: number; kind: string; frame?: string };
    frame: string;
    target?: { selector: string; count?: number };
    measured?: { seenPx: number; minPx: number };
    fixes: { kind: string; applicability: string; edits?: { target: string; attr: string; from: string; to: string }[]; predicted?: { seenPx: number } }[];
  }[];
}

async function checkJson(deck: string): Promise<{ code: number; json: Json }> {
  const result = await runBin(["check", deck, "--json"]);
  return { code: result.code, json: JSON.parse(result.stdout) as Json };
}

const WARNING = "bang-title#head: the heading reads at about 14.6px on a 1920x1080 screen at this stop, under the 24px that can be read; raise its size or show the frame larger";

describe("seen size cli", () => {
  it("AC-SEEN-2 check --json keeps the five keys, adds diagnostics, and exits 1", async () => {
    const { code, json } = await checkJson(fixture("seen-size.html"));
    expect(code).toBe(1);
    expect(Object.keys(json)).toEqual(["ok", "stops", "warnings", "failed", "notes", "diagnostics"]);
    expect(json.stops).toBe(4);
    expect(json.warnings).toEqual([WARNING]);
    const warning = json.diagnostics?.find((d) => d.severity === "warning");
    expect(warning).toMatchObject({ code: "seen-size", message: WARNING, frame: 'frame "parent"', stop: { index: 0, kind: "frame", frame: "parent" } });
    expect(warning?.measured?.minPx).toBe(24);
    expect(warning?.measured?.seenPx).toBeGreaterThan(14.5);
    expect(warning?.measured?.seenPx).toBeLessThan(14.8);

    const line = await runBin(["check", fixture("seen-size.html")]);
    expect(line.code).toBe(1);
    expect(line.stdout).toBe(`warning: ${WARNING}\n1 problem in 4 stops\n`);
  });

  it("AC-SEEN-3 the first fix is a machine raise-size, and applying it clears the warning", async () => {
    const deck = await deckCopy("apply");
    const { json } = await checkJson(deck);
    const fix = json.diagnostics?.find((d) => d.severity === "warning")?.fixes[0];
    expect(fix).toMatchObject({ kind: "raise-size", applicability: "machine", edits: [{ target: "bang-title#head", attr: "size", from: "l", to: "2xl" }] });
    expect(fix?.predicted?.seenPx).toBeGreaterThanOrEqual(24);
    const edit = fix?.edits?.[0];
    expect(edit).toBeDefined();
    const file = await readFile(deck, "utf8");
    await writeFile(deck, file.replace('<bang-title id="head" size="l">', `<bang-title id="head" ${edit?.attr}="${edit?.to}">`));
    const after = await runBin(["check", deck]);
    expect(after.code, after.stdout).toBe(0);
    expect(after.stdout).toBe("ok: 4 stops, no problems\n");
  });

  it("AC-SEEN-4 an info diagnostic stays out of the lines, the warnings and the exit code", async () => {
    const deck = await deckCopy("info-only", (html) => html.replace('size="l">The whole', 'size="2xl">The whole'));
    const { code, json } = await checkJson(deck);
    expect(code).toBe(0);
    expect(json.ok).toBe(true);
    expect(json.warnings).toEqual([]);
    const info = json.diagnostics?.find((d) => d.code === "seen-size");
    expect(info).toMatchObject({ severity: "info", target: { selector: "bang-text#foot" } });
    const line = await runBin(["check", deck]);
    expect(line.code).toBe(0);
    expect(line.stdout).toBe("ok: 4 stops, no problems\n");
  });

  it("AC-SEEN-16 a deck with languages gets lang and a [lang] prefix, one line per warning diagnostic", async () => {
    const deck = await deckCopy("langs", (html) =>
      html
        .replace('<bang-root theme="light">', '<bang-root theme="light" languages="en ja">')
        .replace("The whole picture", '<span lang="en">The whole picture</span><span lang="ja">全体の絵</span>'),
    );
    const { code, json } = await checkJson(deck);
    expect(code).toBe(1);
    const warnings = json.diagnostics?.filter((d) => d.severity === "warning") ?? [];
    expect(warnings.map((d) => d.lang)).toEqual(["en", "ja"]);
    expect(json.warnings).toHaveLength(warnings.length);
    expect(json.warnings.map((w) => w.slice(0, 5))).toEqual(["[en] ", "[ja] "]);
    expect(json.warnings[0]).toBe(`[en] ${WARNING}`);
  });

  it("AC-SEEN-16 a stat value warns while its label stays an info, and the value is not replaced", async () => {
    const deck = await deckCopy("stat", (html) =>
      html
        .replace('size="l">The whole picture', 'size="2xl">The whole picture')
        .replace('<bang-text id="foot" size="s">A note under the heading</bang-text>', '<bang-stat id="x" value="12" label="members"></bang-stat>'),
    );
    const { code, json } = await checkJson(deck);
    expect(code).toBe(1);
    expect(json.warnings).toHaveLength(1);
    expect(json.warnings[0]).toContain("bang-stat#x: the heading reads");
    const mine = json.diagnostics?.filter((d) => d.target?.selector === "bang-stat#x") ?? [];
    expect(mine.map((d) => d.severity).sort()).toEqual(["info", "warning"]);
  });

  it("AC-SEEN-17 a deck with no diagnostics has no diagnostics key", async () => {
    for (const name of ["basic.html", "languages.html"]) {
      const { code, json } = await checkJson(fixture(name));
      expect(code).toBe(0);
      expect(Object.keys(json)).toEqual(["ok", "stops", "warnings", "failed", "notes"]);
    }
  });

  it("AC-SEEN-18 snap prints the heading warning to stderr and still exits 0", async () => {
    const out = join(work, "snap-out");
    const snap = await runBin(["snap", fixture("seen-size.html"), "--out-dir", out]);
    expect(snap.code, snap.stderr).toBe(0);
    expect(snap.stderr).toContain(`warning: ${WARNING}`);
  });
});
