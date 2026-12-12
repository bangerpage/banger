import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, pixelAt, runBin } from "./helpers.js";

let work = "";
let deck = "";
let themeFile = "";
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "banger-theme-e2e-"));
  deck = join(work, "basic.html");
  themeFile = join(work, "theme.json");
  await copyFile(fixture("basic.html"), deck);
});
afterAll(() => rm(work, { recursive: true, force: true }));

async function snapPixel(outDir: string): Promise<{ color: string; stderr: string }> {
  const result = await runBin(["snap", deck, "--stop", "0", "--out", join(outDir, "s.png")]);
  expect(result.code, result.stderr).toBe(0);
  return { color: await pixelAt(await readFile(join(outDir, "s.png")), 40, 40), stderr: result.stderr };
}

describe("theme e2e", () => {
  it("init, apply and snap paint the theme's paper, warn on unreadable colors, and follow edits", async () => {
    const init = await runBin(["theme", "init", themeFile, "--from", "midnight"]);
    expect(init.code, init.stderr).toBe(0);
    const apply = await runBin(["theme", "apply", themeFile, deck]);
    expect(apply.code, apply.stderr).toBe(0);
    const first = await snapPixel(work);
    expect(first.color).toBe("#0F1B2D");
    expect(first.stderr).not.toContain("warning: theme:");

    const theme = JSON.parse(await readFile(themeFile, "utf8")) as Record<string, string>;
    await writeFile(themeFile, JSON.stringify({ ...theme, paper: "#FFFFFF", ink: "#AAAAAA" }));
    const again = await runBin(["theme", "apply", themeFile, deck]);
    expect(again.code, again.stderr).toBe(0);
    expect(again.stderr).toContain("warning: theme: ink #AAAAAA on paper #FFFFFF");
    const second = await snapPixel(work);
    expect(second.color).toBe("#FFFFFF");
    expect(second.stderr).toContain("warning: theme: ink #AAAAAA on paper #FFFFFF");
  });

  it("AC-CAP-21 a fontFiles entry that does not exist is a warning that fails check, not a note", async () => {
    const dir = join(work, "font-files");
    await mkdir(dir, { recursive: true });
    const file = join(dir, "basic.html");
    const themePath = join(dir, "theme.json");
    await copyFile(fixture("basic.html"), file);
    expect((await runBin(["theme", "init", themePath, "--from", "midnight"])).code).toBe(0);
    const theme = JSON.parse(await readFile(themePath, "utf8")) as Record<string, unknown>;
    await writeFile(
      themePath,
      JSON.stringify({ ...theme, fontDisplay: '"Missing Sans", sans-serif', fontFiles: [{ family: "Missing Sans", src: "fonts/missing.woff2" }] }),
    );
    expect((await runBin(["theme", "apply", themePath, file])).code).toBe(0);

    const text = await runBin(["check", file]);
    expect(text.code).toBe(1);
    expect(text.stdout).toContain('warning: theme: the font file "fonts/missing.woff2" could not be loaded; the font stack falls back');
    expect(text.stdout).not.toMatch(/^note:/m);
    const json = await runBin(["check", file, "--json"]);
    const result = JSON.parse(json.stdout) as { ok: boolean; warnings: string[]; notes: string[] };
    expect(json.code).toBe(1);
    expect(result.ok).toBe(false);
    expect(result.warnings.some((w) => w.includes("fonts/missing.woff2"))).toBe(true);
    expect(result.notes).toEqual([]);
  });
});
