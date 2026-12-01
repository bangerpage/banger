import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extractPdf, fixture, runBin, snapshotsMatch } from "./helpers.js";

let work = "";
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "banger-code-e2e-"));
});
afterAll(() => rm(work, { recursive: true, force: true }));

async function deckCopy(name: string, transform: (html: string) => string = (html) => html): Promise<string> {
  const dir = join(work, name);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "code.html");
  await writeFile(file, transform(await readFile(fixture("code.html"), "utf8")));
  return file;
}

describe("code cli", () => {
  it("AC-CSTEP-10 check passes without warnings", async () => {
    const result = await runBin(["check", fixture("code.html")]);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toBe("ok: 1 stops, no problems\n");
  });

  it("AC-CSTEP-10 check warns about a broken focus and exits 1", async () => {
    const deck = await deckCopy("bad", (html) => html.replace('focus="1-3|5-7|9-10"', 'focus="1-3|x|99"'));
    const result = await runBin(["check", deck]);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('focus "x" is not a line number');
  });

  it("AC-CSTEP-10 snap differs between the first and the last stage", async () => {
    const deck = await deckCopy("snap");
    const shot = async (name: string, step: string) => {
      const out = join(work, `${name}.png`);
      const result = await runBin(["snap", deck, "--stop", "0", "--step", step, "--out", out]);
      expect(result.code, result.stderr).toBe(0);
      return readFile(out);
    };
    const first = await shot("first", "1");
    const last = await shot("last", "last");
    expect((await snapshotsMatch(first, last)).match).toBe(false);
  });

  it("AC-CSTEP-10 the PDF carries the code as text", async () => {
    const deck = await deckCopy("pdf");
    const out = join(work, "code.pdf");
    const result = await runBin(["export", deck, "--pdf", "--out", out]);
    expect(result.code, result.stderr).toBe(0);
    const pdf = await extractPdf(out);
    expect(pdf.texts.join(" ")).toContain("computeTotal");
  });
});
