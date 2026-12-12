import { describe, expect, it } from "vitest";
import { stopFileName } from "./capture.js";
import { CliError } from "./errors.js";
import { isAccepted, isDeckPdf, isPrivateName, isPublishPath, isSnapOutput, judgeEntry, leftOutReason, mentionedPaths, parseBangerignore } from "./publish-set.js";
import { pageFileName } from "./workbench.js";

describe("isPublishPath (AC-PUB-14)", () => {
  it("judges by name alone", () => {
    for (const rel of ["index.html", "assets/a.png", "A.PNG", "deck.pdf"]) expect(isPublishPath(rel), rel).toBe(true);
    for (const rel of [".env", "a/.hidden/b.png", "node_modules/x/i.js", "notes.md", "sub/page.html"]) expect(isPublishPath(rel), rel).toBe(false);
  });

  it("accepts index.html and the listed extensions only", () => {
    expect(isAccepted("index.html")).toBe(true);
    expect(isAccepted("a/b.WOFF2")).toBe(true);
    expect(isAccepted("a.html")).toBe(false);
    expect(isAccepted("constructor")).toBe(false);
  });

  it("treats dotfiles and node_modules as private", () => {
    expect(isPrivateName(".git")).toBe(true);
    expect(isPrivateName("node_modules")).toBe(true);
    expect(isPrivateName("assets")).toBe(false);
  });
});

describe("judgeEntry (AC-PUB-14)", () => {
  const file = { isFile: () => true };
  it("separates private names, non-files, unaccepted kinds and publishable files", () => {
    expect(judgeEntry("assets/a.png", file)).toBe("publishable");
    expect(judgeEntry(".env", file)).toBe("private");
    expect(judgeEntry("a/node_modules/x.js", file)).toBe("private");
    expect(judgeEntry("link.png", { isFile: () => false })).toBe("not-a-file");
    expect(judgeEntry("notes.md", file)).toBe("not-accepted");
  });
});

describe("isSnapOutput (AC-PUB-1)", () => {
  it("matches what banger snap writes, also per language", () => {
    for (const n of [1, 12, 100]) {
      expect(isSnapOutput(`snap/${pageFileName("sheet", n)}`)).toBe(true);
      expect(isSnapOutput(`snap/${pageFileName("diff", n)}`)).toBe(true);
    }
    expect(isSnapOutput(`snap/${stopFileName(0, 0)}`)).toBe(true);
    expect(isSnapOutput("snap/stop-0012-step-003.png")).toBe(true);
    expect(isSnapOutput("snap/ja/stop-0012-step-003.png")).toBe(true);
  });

  it("leaves the deck's own material alone", () => {
    for (const rel of ["deck.pdf", "snap/diff.png", "snap/stop-01-step-001.png", "images/sheet-01.png", "assets/diff-02.png", "stop-000-step-000.png"]) {
      expect(isSnapOutput(rel), rel).toBe(false);
    }
  });

  it("knows the deck pdfs", () => {
    for (const rel of ["deck.pdf", "deck.ja.pdf"]) expect(isDeckPdf(rel), rel).toBe(true);
    for (const rel of ["a/deck.pdf", "notes.pdf", "deck.a.b.pdf"]) expect(isDeckPdf(rel), rel).toBe(false);
  });
});

const left = (rules: string, rel: string) => leftOutReason(rel, parseBangerignore(rules));
const sentBy = (rules: string, rel: string) => left(rules, rel) === null;

describe("parseBangerignore and leftOutReason (AC-PUB-2)", () => {
  it("matches a bare name at any depth, and a leading slash at the root only", () => {
    expect(sentBy("notes.pdf", "notes.pdf")).toBe(false);
    expect(sentBy("notes.pdf", "a/notes.pdf")).toBe(false);
    expect(sentBy("/notes.pdf", "notes.pdf")).toBe(false);
    expect(sentBy("/notes.pdf", "a/notes.pdf")).toBe(true);
  });

  it("matches folders, globs and **", () => {
    expect(sentBy("snap/", "snap/a.png")).toBe(false);
    expect(sentBy("snap/", "x/snap/a.png")).toBe(false);
    expect(sentBy("assets/*.json", "assets/a.json")).toBe(false);
    expect(sentBy("assets/*.json", "x/assets/a.json")).toBe(true);
    expect(sentBy("assets/*.json", "assets/sub/a.json")).toBe(true);
    expect(sentBy("**/*.json", "a.json")).toBe(false);
    expect(sentBy("**/*.json", "a/b/c.json")).toBe(false);
    expect(sentBy("data/**", "data/a/b.json")).toBe(false);
    expect(sentBy("data/**", "data")).toBe(true);
    expect(sentBy("*.pdf", "x/y.pdf")).toBe(false);
    expect(sentBy("a.json", "ab.json")).toBe(true);
  });

  it("lets a later rule win", () => {
    expect(sentBy("*.pdf\n!deck.pdf", "deck.pdf")).toBe(true);
    expect(sentBy("*.pdf\n!deck.pdf", "notes.pdf")).toBe(false);
    expect(sentBy("!deck.pdf\n*.pdf", "deck.pdf")).toBe(false);
  });

  it("does not bring back a file inside an excluded folder, like .gitignore", () => {
    expect(sentBy("snap/\n!snap/keep.png", "snap/keep.png")).toBe(false);
    expect(sentBy("snap/*\n!snap/keep.png", "snap/keep.png")).toBe(true);
  });

  it("agrees with .gitignore on the folder examples", () => {
    expect(sentBy("*.pdf\n!docs/", "docs/secret.pdf")).toBe(false);
    expect(sentBy("*.pdf\ndocs/\n!docs/", "docs/secret.pdf")).toBe(false);
    expect(sentBy("a/b/\n!a/", "a/b/x.png")).toBe(false);
    expect(sentBy("docs/\n!docs/keep.pdf", "docs/keep.pdf")).toBe(false);
    expect(sentBy("docs/*\n!docs/keep.pdf", "docs/keep.pdf")).toBe(true);
    expect(sentBy("private/\n!*.png", "private/a.png")).toBe(false);
    expect(sentBy("snap/\n!snap/", "snap/a.png")).toBe(true);
  });

  it("leaves out banger snap output by default, and a ! on the file brings it back", () => {
    const stop = "snap/stop-000-step-000.png";
    expect(left("", stop)).toEqual({ kind: "generated" });
    expect(sentBy("!snap/", stop)).toBe(false);
    expect(sentBy("snap/\n!snap/", stop)).toBe(false);
    expect(sentBy("!snap/**", stop)).toBe(true);
    expect(sentBy("!stop-*.png", stop)).toBe(true);
    expect(left("", "deck.pdf")).toBeNull();
  });

  it("reports the line and the pattern of the rule", () => {
    expect(left("# c\n\nnotes.pdf", "notes.pdf")).toEqual({ kind: "rule", line: 3, pattern: "notes.pdf" });
  });

  it("refuses notation it does not support, with the line number", () => {
    for (const line of ["[ab]", "a?b", "a\\b", "a**b", "a//b", "!", "/"]) {
      let error: unknown;
      try {
        parseBangerignore(`ok.png\n${line}`);
      } catch (e) {
        error = e;
      }
      expect(error, line).toBeInstanceOf(CliError);
      expect((error as CliError).exitCode).toBe(2);
      expect((error as CliError).message).toContain(".bangerignore line 2");
    }
  });

  it("accepts CRLF, a BOM, comments and blank lines", () => {
    const rules = parseBangerignore("\uFEFF# comment\r\n\r\nnotes.pdf \r\n#x\r\n");
    expect(rules.map((r) => r.pattern)).toEqual(["notes.pdf"]);
  });
});

describe("mentionedPaths (AC-PUB-3)", () => {
  const html = (text: string, path = "index.html") => ({ path, text });
  const names = (sources: ReturnType<typeof html>[], candidates: string[]) => [...mentionedPaths(sources, candidates)].sort();

  it("finds names in attributes, urls and strings", () => {
    const text = `<img src="assets/a.png"><img src=assets/b.png/> <div style="background:url(assets/c.png)"> fetch('data/d.json?v=1') "fonts/x.woff2#f" my%20img.png`;
    expect(names([html(text)], ["assets/a.png", "assets/b.png", "assets/c.png", "data/d.json", "fonts/x.woff2", "my img.png", "other.png"])).toEqual(
      ["assets/a.png", "assets/b.png", "assets/c.png", "data/d.json", "fonts/x.woff2", "my img.png"],
    );
  });

  it("resolves relative to the source's folder", () => {
    const css = html("a{background:url(../img/a.png)} b{background:url(b.png)} c{background:url(./c.png)}", "css/site.css");
    expect(names([css], ["img/a.png", "css/b.png", "css/c.png", "other/b.png"])).toEqual(["css/b.png", "css/c.png", "img/a.png"]);
  });

  it("does not count a file naming itself, or a path outside the root", () => {
    expect(names([html("see notes.json", "notes.json")], ["notes.json"])).toEqual([]);
    expect(names([html("../../x.png", "css/a.css")], ["x.png"])).toEqual([]);
  });

  it("does not depend on the number of candidates", () => {
    const candidates = Array.from({ length: 10_000 }, (_, i) => `snap/stop-${String(i).padStart(3, "0")}-step-000.png`);
    const text = `<img src="snap/stop-000-step-000.png">${"x ".repeat(5_000_000)}`;
    const start = Date.now();
    expect(mentionedPaths([html(text)], candidates).size).toBe(1);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
