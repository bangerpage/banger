import { describe, expect, it } from "vitest";
import { isAccepted, isPrivateName, isPublishPath, judgeEntry } from "./publish-set.js";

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
