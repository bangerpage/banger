import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "@cantoo/pdf-lib";
import type { Browser } from "playwright-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CliError } from "../errors.js";
import { defaultPdfPath, exportPdfs } from "./pdf.js";

describe("defaultPdfPath", () => {
  it("adds the language before .pdf only when there is one", () => {
    expect(defaultPdfPath("/x/deck.html")).toBe("/x/deck.pdf");
    expect(defaultPdfPath("/x/deck.html", "en")).toBe("/x/deck.en.pdf");
    expect(defaultPdfPath("/x/deck.html", "zh-TW")).toBe("/x/deck.zh-TW.pdf");
  });
});

interface FakeDeck {
  /** Per language tag, the stops' steps. */
  languages: Record<string, number[]>;
  /** `ready()` reports a failure in this language. */
  failIn?: string;
  /** `goto` never settles in this language. */
  hangIn?: string;
  /** `ready()` reports a failure with this reason at `"<stop>/<step>"`. */
  failAt?: Record<string, string>;
  events: string[];
}

/** A browser whose page serves `deck` and returns a one-page PDF for each `pdf()` call. */
function fakeLaunchers(deck: FakeDeck) {
  let language = "";
  const tags = Object.keys(deck.languages);
  const page = {
    on: () => {},
    goto: async (url: string) => {
      language = new URL(url).searchParams.get("lang") ?? tags[0]!;
    },
    waitForFunction: async () => {},
    setDefaultTimeout: () => {},
    title: async () => "deck",
    evaluate: async (_fn: unknown, arg?: unknown) => {
      if (arg === undefined && typeof _fn === "function") {
        const text = String(_fn);
        if (text.includes("getPath")) return deck.languages[language]!.map((steps) => ({ steps }));
        if (text.includes("getLanguages")) return { languages: tags.filter((tag) => tag !== ""), language };
      }
      if (typeof arg === "number") return true;
      if (deck.hangIn === language) return new Promise<never>(() => {});
      deck.events.push(`goto ${language}`);
      const { stop, step } = arg as { stop: number; step: number };
      const reason = deck.failIn === language ? "boom" : deck.failAt?.[`${stop}/${step}`];
      return {
        ok: reason === undefined,
        failed: reason === undefined ? [] : [{ selector: "#c", tag: "bang-chart", reason }],
        warnings: [],
      };
    },
    pdf: async () => {
      deck.events.push(`pdf ${language}`);
      const doc = await PDFDocument.create();
      doc.addPage([100, 100]);
      return Buffer.from(await doc.save());
    },
  };
  const browser = { newContext: async () => ({ newPage: async () => page }), close: async () => {} };
  const launch = async () => browser as unknown as Browser;
  return { chrome: launch, chromium: launch };
}

const restores: Array<() => void> = [];
const afterEachRestore = (spy: { mockRestore(): void }) => restores.push(() => spy.mockRestore());
afterEach(() => restores.splice(0).forEach((restore) => restore()));

describe("exportPdfs", () => {
  let dir = "";
  let file = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "banger-pdf-"));
    file = join(dir, "deck.html");
    await writeFile(file, "<!doctype html><bang-root></bang-root>");
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("AC-CAP-7 merges page by page into one PDF and writes through a temporary file", async () => {
    const deck: FakeDeck = { languages: { "": [0, 2] }, events: [] };
    const original = PDFDocument.prototype.copyPages;
    const spy = vi.spyOn(PDFDocument.prototype, "copyPages").mockImplementation(function (this: PDFDocument, ...args) {
      deck.events.push("merge");
      return original.apply(this, args);
    });
    afterEachRestore(spy);
    const [outcome] = await exportPdfs(file, { launchers: fakeLaunchers(deck), steps: "all", onWarning: () => {} });
    expect(outcome!.failures).toEqual([]);
    expect(deck.events.filter((e) => e.startsWith("pdf"))).toHaveLength(4);
    // Each page is merged before the next one is rendered to PDF.
    const order = deck.events.filter((e) => e === "merge" || e.startsWith("pdf"));
    expect(order).toEqual(["pdf ", "merge", "pdf ", "merge", "pdf ", "merge", "pdf ", "merge"]);
    const pdf = await PDFDocument.load(await readFile(outcome!.path!));
    expect(pdf.getPageCount()).toBe(4);
    expect((await readdir(dir)).sort()).toEqual(["deck.html", "deck.pdf"]);
  });

  it("AC-CAP-7 writes nothing for a language with a ready failure", async () => {
    const deck: FakeDeck = { languages: { "": [0, 1] }, failIn: "", events: [] };
    const [outcome] = await exportPdfs(file, { launchers: fakeLaunchers(deck), steps: "all", onWarning: () => {} });
    expect(outcome!.path).toBeUndefined();
    expect(outcome!.failures).toHaveLength(1);
    expect(await readdir(dir)).toEqual(["deck.html"]);
  });

  it("AC-CAP-7 after a ready failure, still visits every later state but renders no more pages", async () => {
    const deck: FakeDeck = { languages: { "": [0, 1, 0] }, failAt: { "1/0": "first", "2/0": "second" }, events: [] };
    const [outcome] = await exportPdfs(file, { launchers: fakeLaunchers(deck), steps: "all", onWarning: () => {} });
    expect(deck.events.filter((e) => e.startsWith("goto"))).toHaveLength(4);
    expect(deck.events.filter((e) => e.startsWith("pdf"))).toHaveLength(1);
    expect(outcome!.path).toBeUndefined();
    expect(outcome!.failures).toHaveLength(2);
    expect(outcome!.failures.join("\n")).toContain("first");
    expect(outcome!.failures.join("\n")).toContain("second");
    expect(await readdir(dir)).toEqual(["deck.html"]);
  });

  it("AC-CAP-7 a deadline stops everything and names the PDFs already written", async () => {
    const deck: FakeDeck = { languages: { en: [0], ja: [0] }, hangIn: "ja", events: [] };
    const error = await exportPdfs(file, {
      launchers: fakeLaunchers(deck),
      lang: "all",
      stateTimeoutMs: 50,
      onWarning: () => {},
    }).catch((e) => e);
    expect(error).toBeInstanceOf(CliError);
    expect(error.exitCode).toBe(1);
    expect(error.message).toContain("[ja] stop 0 step 0 did not finish rendering within 50ms");
    expect(error.message).toContain(`already written: ${defaultPdfPath(file, "en")}`);
    expect((await readdir(dir)).sort()).toEqual(["deck.en.pdf", "deck.html"]);
  });
});
