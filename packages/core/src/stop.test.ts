import { describe, expect, it, vi } from "vitest";
import { readStop } from "./stop.js";

function fake(attrs: Record<string, string>, notes: { lang?: string; text: string }[]): Element {
  const children = notes.map((n) => ({
    localName: "bang-notes",
    textContent: n.text,
    getAttribute: (name: string) => (name === "lang" ? (n.lang ?? null) : null),
  }));
  return {
    children,
    getAttribute: (name: string) => attrs[name] ?? null,
    hasAttribute: (name: string) => name in attrs,
  } as unknown as Element;
}

describe("readStop notes", () => {
  const el = fake({ frame: "a" }, [
    { lang: "ja", text: "日本語" },
    { text: "any" },
    { lang: "en", text: "English" },
  ]);

  it("picks the notes whose lang matches, ignoring case", () => {
    expect(readStop(el, "en").notes).toBe("English");
    expect(readStop(el, "JA").notes).toBe("日本語");
  });

  it("falls back to notes without lang, then to the first", () => {
    expect(readStop(el, "fr").notes).toBe("any");
    const onlyLang = fake({ frame: "a" }, [{ lang: "ja", text: "日本語" }, { lang: "en", text: "English" }]);
    expect(readStop(onlyLang, "fr").notes).toBe("日本語");
  });

  it("takes the first notes in a deck without languages", () => {
    expect(readStop(el).notes).toBe("日本語");
    expect(readStop(el, "").notes).toBe("日本語");
  });
});

describe("readStop motion", () => {
  it("AC-MOTION-2 carries motion on every kind of stop", () => {
    const attrs: Record<string, string>[] = [
      { overview: "", motion: "none" },
      { frame: "a", focus: "x", motion: "none" },
      { frame: "a", region: "0,0,0.5,0.5", motion: "none" },
      { frame: "a", motion: "none" },
    ];
    const kinds = attrs.map((a) => readStop(fake(a, [])).stop);
    expect(kinds.map((s) => s.kind)).toEqual(["overview", "focus", "region", "frame"]);
    for (const stop of kinds) expect(stop.motion).toBe("none");
  });

  it("AC-MOTION-2 leaves the key out without the attribute and ignores an unknown value", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect("motion" in readStop(fake({ frame: "a" }, [])).stop).toBe(false);
    expect("motion" in readStop(fake({ frame: "a", motion: "fast" }, [])).stop).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
