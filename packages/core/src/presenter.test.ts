import { describe, expect, it } from "vitest";
import { channelNameFor, newSyncId, presenterUrl, syncIdOf } from "./presenter.js";

describe("syncIdOf", () => {
  it("reads a well-formed id", () => {
    expect(syncIdOf("?sync=abc_DEF-123")).toBe("abc_DEF-123");
    expect(syncIdOf("?mode=presenter&sync=0123456789abcdef")).toBe("0123456789abcdef");
  });
  it("ignores a missing, empty, too long or malformed id", () => {
    expect(syncIdOf("")).toBeNull();
    expect(syncIdOf("?sync=")).toBeNull();
    expect(syncIdOf(`?sync=${"a".repeat(65)}`)).toBeNull();
    expect(syncIdOf("?sync=a%2Fb")).toBeNull();
    expect(syncIdOf("?sync=a%20b")).toBeNull();
  });
  it("takes the first of several", () => {
    expect(syncIdOf("?sync=one&sync=two")).toBe("one");
  });
  it("accepts 64 characters", () => {
    expect(syncIdOf(`?sync=${"a".repeat(64)}`)).toBe("a".repeat(64));
  });
});

describe("newSyncId", () => {
  it("is 16 hex digits, differs between calls and passes syncIdOf", () => {
    const a = newSyncId();
    const b = newSyncId();
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(a).not.toBe(b);
    expect(syncIdOf(`?sync=${a}`)).toBe(a);
  });
});

describe("presenterUrl", () => {
  it("is the same address before and after the audience window has the sync id in its own", () => {
    const first = presenterUrl("http://x.test/deck.html?lang=ja#stop=1&step=0", "abc");
    expect(first).toBe("http://x.test/deck.html?mode=presenter&sync=abc&lang=ja#stop=1&step=0");
    expect(presenterUrl("http://x.test/deck.html?lang=ja&sync=abc#stop=1&step=0", "abc")).toBe(first);
    expect(presenterUrl("http://x.test/deck.html?sync=abc&lang=ja#stop=1&step=0", "abc")).toBe(first);
  });
  it("always has a fragment in a named group, so opening it again does not reload", () => {
    expect(presenterUrl("http://x.test/deck.html", "abc")).toBe("http://x.test/deck.html?mode=presenter&sync=abc#");
  });
  it("adds only the mode without an id", () => {
    expect(presenterUrl("http://x.test/deck.html?a=1", null)).toBe("http://x.test/deck.html?mode=presenter&a=1");
  });
});

describe("channelNameFor", () => {
  it("keeps the old name without an id", () => {
    expect(channelNameFor("http://x.test", "/deck.html", null)).toBe("bang:http://x.test/deck.html");
  });
  it("adds the id", () => {
    expect(channelNameFor("http://x.test", "/deck.html", "abc")).toBe("bang:http://x.test/deck.html?sync=abc");
  });
});
