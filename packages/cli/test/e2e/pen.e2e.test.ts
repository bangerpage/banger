import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countPathOps, fixture, runBin, snapshotsMatch } from "./helpers.js";

let work = "";
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "banger-pen-e2e-"));
});
afterAll(() => rm(work, { recursive: true, force: true }));

async function deckCopy(name: string, transform: (html: string) => string = (html) => html): Promise<string> {
  const dir = join(work, name);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "pen.html");
  await writeFile(file, transform(await readFile(fixture("pen.html"), "utf8")));
  return file;
}

const withoutPens = (html: string) => html.replace(/<bang-pen[^>]*><\/bang-pen>\s*/g, "");

describe("pen cli", () => {
  it("AC-PEN-14 check passes without warnings", async () => {
    const result = await runBin(["check", fixture("pen.html")]);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toBe("ok: 1 stops, no problems\n");
  });

  it("AC-PEN-14 check warns when a target id is broken and exits 1", async () => {
    const deck = await deckCopy("bad", (html) => html.replace('id="item"', 'id="gone"'));
    const result = await runBin(["check", deck]);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('target="item" does not match any element in frame "marks"');
  });

  it("AC-PEN-14 snap is deterministic and marks change the image", async () => {
    const deck = await deckCopy("snap");
    const bare = await deckCopy("bare", withoutPens);
    const shot = async (name: string, file: string) => {
      const out = join(work, `${name}.png`);
      const result = await runBin(["snap", file, "--stop", "0", "--step", "last", "--out", out]);
      expect(result.code, result.stderr).toBe(0);
      return readFile(out);
    };
    const first = await shot("first", deck);
    const again = await shot("again", deck);
    const plain = await shot("plain", bare);
    // Text anti-aliasing can move by a pixel between runs under load, so compare pixels, not bytes.
    expect((await snapshotsMatch(again, first)).match).toBe(true);
    expect(plain.equals(first)).toBe(false);
  });

  it("AC-PEN-14 the PDF carries the marks as paths", async () => {
    const deck = await deckCopy("pdf");
    const bare = await deckCopy("pdf-bare", withoutPens);
    const withOut = join(work, "pen-with.pdf");
    const withoutOut = join(work, "pen-without.pdf");
    expect((await runBin(["export", deck, "--pdf", "--out", withOut])).code).toBe(0);
    expect((await runBin(["export", bare, "--pdf", "--out", withoutOut])).code).toBe(0);
    expect(await countPathOps(withOut)).toBeGreaterThan(await countPathOps(withoutOut));
  });
});
