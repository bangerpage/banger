import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, runBin } from "./helpers.js";

let work = "";
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "banger-time-e2e-"));
});
afterAll(() => rm(work, { recursive: true, force: true }));

async function deckCopy(name: string, source: string, transform: (html: string) => string): Promise<string> {
  const dir = join(work, name);
  await mkdir(dir, { recursive: true });
  const file = join(dir, source);
  await writeFile(file, transform(await readFile(fixture(source), "utf8")));
  return file;
}

describe("banger time", () => {
  it("AC-TIME-1 prints a line per language, and a verdict against the slot, exiting 0", async () => {
    const result = await runBin(["time", fixture("languages.html"), "--slot", "1"]);
    expect(result.code, result.stderr).toBe(0);
    const lines = result.stdout.trim().split("\n");
    expect(lines[0]).toMatch(/^ja: 3 stops \(\d+ steps\), notes \d+ chars → about [\d.]+ min \([\d.]+-[\d.]+ min\), slot 1 min: under by [\d.]+ min \(\d+%\)$/);
    expect(lines.some((line) => /^en: 3 stops \(\d+ steps\), notes \d+ words → about /.test(line))).toBe(true);
    expect(lines.filter((line) => line.includes("longest:"))).toHaveLength(2);
  });

  it("AC-TIME-3 --json has the contract's keys in order", async () => {
    const result = await runBin(["time", fixture("languages.html"), "--slot", "30", "--json"]);
    expect(result.code, result.stderr).toBe(0);
    const json = JSON.parse(result.stdout);
    expect(Object.keys(json)).toEqual(["slotMinutes", "languages"]);
    expect(json.slotMinutes).toBe(30);
    expect(json.languages.map((entry: { language: string }) => entry.language)).toEqual(["ja", "en"]);
    expect(Object.keys(json.languages[0])).toEqual([
      "language", "stops", "steps", "unit", "notesUnits", "emptyNotes", "minutes", "range", "deltaMinutes", "deltaRatio", "longest",
    ]);
    expect(Object.keys(JSON.parse((await runBin(["time", fixture("languages.html"), "--json"])).stdout))).toEqual(["languages"]);
  });

  it("AC-TIME-4 a deck without languages is read by its html lang: chars for ja, words for en", async () => {
    const ja = await runBin(["time", fixture("basic.html"), "--json"]);
    expect(ja.code, ja.stderr).toBe(0);
    const [jaEntry] = JSON.parse(ja.stdout).languages;
    expect(jaEntry).toMatchObject({ language: "", unit: "chars", stops: 5 });
    expect((await runBin(["time", fixture("basic.html")])).stdout).toMatch(/^5 stops \(\d+ steps\), notes \d+ chars/);

    const deck = await deckCopy("en", "basic.html", (html) => html.replace('<html lang="ja">', '<html lang="en">'));
    const en = await runBin(["time", deck, "--json"]);
    expect(en.code, en.stderr).toBe(0);
    expect(JSON.parse(en.stdout).languages[0]).toMatchObject({ language: "", unit: "words", stops: 5 });

    const odd = await deckCopy("en-us", "basic.html", (html) => html.replace('<html lang="ja">', '<html lang="en_US">'));
    const oddRun = await runBin(["time", odd, "--json"]);
    expect(oddRun.code, oddRun.stderr).toBe(0);
    expect(JSON.parse(oddRun.stdout).languages[0]).toMatchObject({ unit: "words", stops: 5 });
  });

  it("AC-TIME-3 a bad --slot, an unknown option and a missing deck exit 2", async () => {
    for (const args of [["--slot", "0"], ["--slot", "abc"], ["--slot"], ["--lang", "ja"]]) {
      const result = await runBin(["time", fixture("basic.html"), ...args]);
      expect(result.code, args.join(" ")).toBe(2);
      expect(result.stderr).toMatch(/^banger: /);
    }
    expect((await runBin(["time", join(work, "missing.html"), "--slot", "0"])).stderr).toContain("invalid --slot");
    expect((await runBin(["time", join(work, "missing.html")])).code).toBe(2);
  });
});
