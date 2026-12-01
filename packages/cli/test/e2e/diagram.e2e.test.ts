import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extractPdf, fixture, runBin, snapshotsMatch } from "./helpers.js";

let work = "";
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "banger-diagram-e2e-"));
});
afterAll(() => rm(work, { recursive: true, force: true }));

async function deckCopy(name: string, transform: (html: string) => string = (html) => html): Promise<string> {
  const dir = join(work, name);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "diagram.html");
  await writeFile(file, transform(await readFile(fixture("diagram.html"), "utf8")));
  return file;
}

describe("diagram cli", () => {
  it("AC-DIAG-4 check passes the fixture without warnings", async () => {
    const result = await runBin(["check", fixture("diagram.html")]);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toBe("ok: 2 stops, no problems\n");
  });

  it("AC-DIAG-4 check reports a diagram with a syntax error as ready failed and exits 1", async () => {
    const deck = await deckCopy("bad", (html) => html.replace("A[Start] --> B[Finish]", "A[Start] --> \n B ==>> C"));
    const result = await runBin(["check", deck]);
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).toContain("ready failed: bang-diagram");
  });

  it("AC-DIAG-4 snap differs between the first and the last stage", async () => {
    const deck = await deckCopy("snap");
    const shot = async (name: string, step: string) => {
      const out = join(work, `${name}.png`);
      const result = await runBin(["snap", deck, "--stop", "0", "--step", step, "--out", out]);
      expect(result.code, result.stderr).toBe(0);
      return readFile(out);
    };
    const first = await shot("first", "1");
    const last = await shot("last", "last");
    // The nodes are small and pale next to the page, so the default 0.2% of pixels is more than the whole difference.
    expect((await snapshotsMatch(first, last, { maxRatio: 0.0002 })).match).toBe(false);
  });

  it("AC-DIAG-4 the PDF carries the labels as text", async () => {
    const deck = await deckCopy("pdf");
    const out = join(work, "diagram.pdf");
    const result = await runBin(["export", deck, "--pdf", "--out", out]);
    expect(result.code, result.stderr).toBe(0);
    const pdf = await extractPdf(out);
    const text = pdf.texts.join(" ");
    expect(text).toContain("Publish");
    expect(text).toContain("Preview");
  });
});
