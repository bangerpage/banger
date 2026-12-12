import { describe, expect, it } from "vitest";
import { channelNameFor, newSyncId, syncIdOf } from "./presenter.js";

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

describe("channelNameFor", () => {
  it("keeps the old name without an id", () => {
    expect(channelNameFor("http://x.test", "/deck.html", null)).toBe("bang:http://x.test/deck.html");
  });
  it("adds the id", () => {
    expect(channelNameFor("http://x.test", "/deck.html", "abc")).toBe("bang:http://x.test/deck.html?sync=abc");
  });
});
