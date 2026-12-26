import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findDraft, HEADINGS, parseSelfReport } from "./draft.js";

const draft = (a: string, b: string, c: string) =>
  `# title\n\n<!-- hint -->\n\n${HEADINGS.worked}\n\n<!-- x -->\n${a}\n\n${HEADINGS.investigated}\n\n${b}\n\n${HEADINGS.beyond}\n\n${c}\n`;

describe("parseSelfReport", () => {
  it("reads three written sections", () => {
    const r = parseSelfReport(draft("fine", "looked it up", "wanted a stamp"));
    expect(r.found).toBe(true);
    expect(r.worked).toEqual({ chars: 4, text: "fine" });
    expect(r.investigated.text).toBe("looked it up");
    expect(r.beyond.chars).toBe("wanted a stamp".length);
  });

  it("leaves empty sections empty and does not throw on odd input", () => {
    const partial = parseSelfReport(draft("fine", "", ""));
    expect(partial.investigated).toEqual({ chars: 0, text: "" });
    expect(parseSelfReport("no headings here").worked.chars).toBe(0);
    expect(parseSelfReport(`${HEADINGS.worked}\n\n<!-- only a hint -->\n`).worked.chars).toBe(0);
    const none = parseSelfReport(null);
    expect(none).toMatchObject({ found: false, worked: { chars: 0 } });
  });
});

describe("findDraft", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "eval-draft-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("returns null without a draft and the newest one with several", () => {
    expect(findDraft(dir)).toBeNull();
    for (const [name, text, when] of [["banger-feedback-a", "old", 1000], ["banger-feedback-b", "new", 2000]] as const) {
      mkdirSync(join(dir, ".tmp", name), { recursive: true });
      const file = join(dir, ".tmp", name, "feedback.md");
      writeFileSync(file, text);
      utimesSync(file, when, when);
    }
    expect(findDraft(dir)?.text).toBe("new");
  });

  it.each([".tmp", ".tmp/banger-feedback-x", ".tmp/banger-feedback-x/feedback.md"])("does not follow a symlink at %s", (link) => {
    const outside = join(dir, "outside");
    mkdirSync(join(outside, "banger-feedback-x"), { recursive: true });
    writeFileSync(join(outside, "banger-feedback-x/feedback.md"), "private");
    const run = join(dir, "run");
    mkdirSync(join(run, link, ".."), { recursive: true });
    const target = { ".tmp": "", ".tmp/banger-feedback-x": "banger-feedback-x", ".tmp/banger-feedback-x/feedback.md": "banger-feedback-x/feedback.md" }[link]!;
    symlinkSync(join(outside, target), join(run, link));
    expect(findDraft(run)).toBeNull();
  });
});
