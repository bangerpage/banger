import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, runBin, snapshotsMatch } from "./helpers.js";

let work = "";
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "banger-lit-e2e-"));
});
afterAll(() => rm(work, { recursive: true, force: true }));

async function deckCopy(name: string, transform: (html: string) => string = (html) => html): Promise<string> {
  const dir = join(work, name);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "lit.html");
  await writeFile(file, transform(await readFile(fixture("lit.html"), "utf8")));
  return file;
}

describe("lit cli", () => {
  it("AC-LIT-11 check passes without warnings", async () => {
    const result = await runBin(["check", fixture("lit.html")]);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toBe("ok: 1 stops, no problems\n");
  });

  it("AC-LIT-11 check warns about a bad data-lit and exits 1", async () => {
    const deck = await deckCopy("bad", (html) => html.replace('data-lit="2-2"', 'data-lit="2-1"'));
    const result = await runBin(["check", deck]);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('data-lit="2-1" is not "n" or "n-m"');
  });

  it("AC-LIT-11 snap is deterministic and the first and last steps differ", async () => {
    const deck = await deckCopy("snap");
    const shot = async (name: string, step: string) => {
      const out = join(work, `${name}.png`);
      const result = await runBin(["snap", deck, "--stop", "0", "--step", step, "--out", out]);
      expect(result.code, result.stderr).toBe(0);
      return readFile(out);
    };
    const first = await shot("first", "0");
    const again = await shot("again", "0");
    const last = await shot("last", "last");
    // Text anti-aliasing can move by a pixel between runs under load, so compare pixels, not bytes.
    expect((await snapshotsMatch(again, first)).match).toBe(true);
    expect(last.equals(first)).toBe(false);
  });
});
