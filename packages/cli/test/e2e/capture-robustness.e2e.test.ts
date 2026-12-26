import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withCapture } from "../../src/capture.js";
import { CliError } from "../../src/errors.js";
import { fixture, runBin } from "./helpers.js";

const run = promisify(execFile);
const shortenDeadline = join(dirname(fileURLToPath(import.meta.url)), "preload/shorten-state-deadline.mjs");

let work = "";
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "banger-robust-e2e-"));
});
afterAll(() => rm(work, { recursive: true, force: true }));

let counter = 0;
/** A folder of its own for one test. */
async function folder(): Promise<string> {
  const dir = join(work, `t${++counter}`);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** A copy of a fixture with `transform` applied, in a folder of its own. */
async function deckFrom(base: "basic.html" | "languages.html", transform: (html: string) => string): Promise<string> {
  const dir = await folder();
  const file = join(dir, base);
  await writeFile(file, transform(await readFile(fixture(base), "utf8")));
  return file;
}

const withScript = (script: string) => (html: string) => html.replace("</body>", `<script>${script}</script>\n</body>`);
const HANG_GOTO = 'customElements.whenDefined("bang-root").then(() => { document.querySelector("bang-root").goto = () => { for (;;) {} }; });';
const HANG_ON_LOAD = "for (;;) {}";
/** `goto` rejects for stop 1, in the language `lang` only when one is given. */
const rejectAtStopOne = (lang?: string) =>
  `customElements.whenDefined("bang-root").then(() => {
  const root = document.querySelector("bang-root");
  const original = root.goto.bind(root);
  root.goto = (stop, step) =>
    stop === 1 && ${lang ? `new URLSearchParams(location.search).get("lang") === "${lang}"` : "true"}
      ? Promise.reject(new Error("render failed on purpose"))
      : original(stop, step);
});`;

const names = async (dir: string) => (await readdir(dir)).sort();

/** The command lines of the browsers this test run started: the ones whose profile is under its own `TMPDIR`. */
async function browsersUnder(tmp: string): Promise<number> {
  const { stdout } = await run("ps", ["-eo", "args"], { maxBuffer: 16 * 1024 * 1024 });
  return stdout.split("\n").filter((line) => line.includes(`--user-data-dir=${tmp}/playwright_chromiumdev_profile-`)).length;
}

async function untilNoBrowsers(tmp: string): Promise<number> {
  let count = await browsersUnder(tmp);
  for (let waited = 0; count > 0 && waited < 5000; waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    count = await browsersUnder(tmp);
  }
  return count;
}

describe("capture robustness", () => {
  it("AC-CAP-5 a deck whose goto or loading never returns ends within the deadline and leaves no browser behind", async () => {
    const previous = process.env.TMPDIR;
    for (const script of [HANG_GOTO, HANG_ON_LOAD]) {
      const tmp = await folder();
      process.env.TMPDIR = tmp;
      try {
        const file = await deckFrom("basic.html", withScript(script));
        const started = Date.now();
        const error = (await withCapture(file, { stateTimeoutMs: 2000, onWarning: () => {} }, async (session) => {
          if (script === HANG_GOTO) await session.goto({ stop: 0, step: 0 });
        }).catch((e: unknown) => e)) as CliError;
        expect(error, script).toBeInstanceOf(CliError);
        expect(error.exitCode).toBe(1);
        expect(error.message).toMatch(script === HANG_GOTO ? /stop 0 step 0 did not finish rendering within 2000ms/ : /did not respond within 2000ms while loading/);
        expect(Date.now() - started).toBeLessThan(20_000);
        expect(await untilNoBrowsers(tmp), script).toBe(0);
      } finally {
        if (previous === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = previous;
      }
    }
  });

  it("AC-CAP-5 banger snap with the default deadline exits 1 and says which state timed out", async () => {
    const file = await deckFrom("basic.html", withScript(HANG_GOTO));
    const tmp = await folder();
    const out = join(await folder(), "out");
    const started = Date.now();
    const result = await runBin(["snap", file, "--out-dir", out], { env: { TMPDIR: tmp, NODE_OPTIONS: `--import ${shortenDeadline}` } });
    // The preload shortens only a timer of exactly the default deadline; any other delay keeps the run past this.
    expect(Date.now() - started).toBeLessThan(40_000);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("stop 0 step 0 did not finish rendering within 60000ms (the runtime may be hung)");
    expect(await untilNoBrowsers(tmp)).toBe(0);
  });

  it("AC-CAP-11 a deck with 1001 frames snaps stop 1000 as stop-1000-step-000.png", async () => {
    const frames = Array.from(
      { length: 1001 },
      (_, i) => `<bang-frame id="f${i}" at="${i % 40},${Math.floor(i / 40)}"><bang-title>${i}</bang-title></bang-frame>`,
    ).join("\n");
    const stops = Array.from({ length: 1001 }, (_, i) => `<bang-stop frame="f${i}"></bang-stop>`).join("");
    const file = await deckFrom("basic.html", (html) =>
      html.replace(/<bang-root theme="light">[\s\S]*<\/bang-root>/, `<bang-root theme="light">\n${frames}\n<bang-path>${stops}</bang-path>\n</bang-root>`),
    );
    const out = join(await folder(), "out");
    const result = await runBin(["snap", file, "--stop", "1000", "--out-dir", out]);
    expect(result.code, result.stderr).toBe(0);
    expect(await names(out)).toEqual(["stop-1000-step-000.png"]);
  });

  describe("a failed snap keeps the earlier output", () => {
    const earlier = async (out: string, files: string[]) => {
      await mkdir(out, { recursive: true });
      for (const name of files) await writeFile(join(out, name), `earlier ${name}`);
    };
    const contents = async (dir: string) => Promise.all((await names(dir)).map(async (name) => [name, await readFile(join(dir, name), "utf8")]));

    it("AC-CAP-12 leaves the earlier PNG set and no stage folder when the second state fails", async () => {
      const file = await deckFrom("basic.html", withScript(rejectAtStopOne()));
      const out = join(await folder(), "out");
      await earlier(out, ["stop-000-step-000.png", "stop-001-step-000.png", "stop-009-step-000.png", "notes.txt"]);
      const before = await contents(out);
      const result = await runBin(["snap", file, "--out-dir", out]);
      expect(result.code).not.toBe(0);
      expect(await contents(out)).toEqual(before);
    });

    it("AC-CAP-13 snap --lang all replaces every language or none", async () => {
      const file = await deckFrom("languages.html", withScript(rejectAtStopOne("en")));
      const out = join(await folder(), "out");
      await earlier(join(out, "ja"), ["stop-000-step-000.png"]);
      await earlier(join(out, "en"), ["stop-000-step-000.png"]);
      const before = [await contents(join(out, "ja")), await contents(join(out, "en"))];
      const result = await runBin(["snap", file, "--lang", "all", "--out-dir", out]);
      expect(result.code).not.toBe(0);
      expect([await contents(join(out, "ja")), await contents(join(out, "en"))]).toEqual(before);
      expect(await names(out)).toEqual(["en", "ja"]);
    });

    it("AC-CAP-14 exits 2 and keeps the earlier set when a new file cannot take its place", async () => {
      const file = await deckFrom("basic.html", (html) => html);
      const out = join(await folder(), "out");
      await earlier(out, ["stop-000-step-000.png", "stop-001-step-000.png"]);
      await mkdir(join(out, "stop-002-step-000.png"));
      const result = await runBin(["snap", file, "--out-dir", out]);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("stop-002-step-000.png");
      expect(await readFile(join(out, "stop-000-step-000.png"), "utf8")).toBe("earlier stop-000-step-000.png");
      expect(await readFile(join(out, "stop-001-step-000.png"), "utf8")).toBe("earlier stop-001-step-000.png");
      expect(await names(out)).toEqual(["stop-000-step-000.png", "stop-001-step-000.png", "stop-002-step-000.png"]);
    });

    it("AC-CAP-16 snap --sheet keeps the earlier sheet and prints no wrote line when a state fails", async () => {
      const file = await deckFrom("basic.html", withScript(rejectAtStopOne()));
      const out = join(await folder(), "out");
      await earlier(out, ["sheet-01.png"]);
      const result = await runBin(["snap", file, "--sheet", "--out-dir", out]);
      expect(result.code).not.toBe(0);
      expect(result.stdout).not.toContain("wrote");
      expect(await contents(out)).toEqual([["sheet-01.png", "earlier sheet-01.png"]]);
    });
  });

  it("AC-CAP-16 snap --sheet prints the final paths after it has replaced the earlier sheet", async () => {
    const out = join(await folder(), "out");
    await mkdir(out, { recursive: true });
    await writeFile(join(out, "sheet-07.png"), "stale");
    const result = await runBin(["snap", fixture("basic.html"), "--sheet", "--out-dir", out]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain(`wrote ${join(out, "sheet-01.png")}`);
    expect(await names(out)).toEqual(["sheet-01.png"]);
  });

  it("AC-CAP-17 snap --stop with --out replaces the file and leaves no temporary file", async () => {
    const out = join(await folder(), "shot.png");
    await writeFile(out, "earlier");
    const result = await runBin(["snap", fixture("basic.html"), "--stop", "0", "--out", out]);
    expect(result.code, result.stderr).toBe(0);
    expect((await readFile(out)).subarray(1, 4).toString()).toBe("PNG");
    expect(await names(join(out, ".."))).toEqual(["shot.png"]);
  });
});
