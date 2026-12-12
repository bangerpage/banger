import { describe, expect, it } from "vitest";
import { parseDeckResult, parseMe, parseUploadPlan } from "./shapes.js";

describe("parseMe", () => {
  it("needs a username and passes other fields through", () => {
    expect(parseMe({ username: "a", id: "x", plan: "free" })).toEqual({ username: "a", id: "x", plan: "free" });
    for (const bad of [undefined, null, [], "a", {}, { username: "" }, { username: 1 }]) expect(parseMe(bad), JSON.stringify(bad)).toBeUndefined();
  });
});

describe("parseUploadPlan", () => {
  const blob = { path: "index.html", sha256: "ab", method: "PUT", url: "https://blob.example/x" };
  it("accepts a plan and keeps unknown fields", () => {
    const plan = { upload_id: "u1", extra: 1, uploads: [{ ...blob, more: true }] };
    expect(parseUploadPlan(plan)).toEqual(plan);
    expect(parseUploadPlan({ upload_id: "u1", uploads: [{ ...blob, method: null }] })).toBeDefined();
    expect(parseUploadPlan({ upload_id: "u1", uploads: [] })).toBeDefined();
  });
  it("rejects missing or mistyped fields", () => {
    for (const bad of [
      null,
      {},
      { upload_id: "", uploads: [] },
      { upload_id: "u", uploads: {} },
      { upload_id: "u", uploads: [null] },
      { upload_id: "u", uploads: [{ ...blob, path: 1 }] },
      { upload_id: "u", uploads: [{ ...blob, sha256: undefined }] },
      { upload_id: "u", uploads: [{ ...blob, url: "javascript:x" }] },
      { upload_id: "u", uploads: [{ ...blob, url: 3 }] },
    ]) {
      expect(parseUploadPlan(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });
});

describe("parseDeckResult", () => {
  it("needs a valid slug", () => {
    for (const bad of [null, [], {}, { slug: "" }, { slug: "-x" }, { slug: 1 }, { slug: "a b" }]) expect(parseDeckResult(bad), JSON.stringify(bad)).toBeUndefined();
  });
  it("keeps a usable url, version and extras", () => {
    expect(parseDeckResult({ slug: "talk", url: "https://x.test/u/talk", version: 2, runtime_version: "1", direct_url: "d", other: 1 })).toEqual({
      slug: "talk",
      url: "https://x.test/u/talk",
      version: 2,
      runtime_version: "1",
      direct_url: "d",
      other: 1,
    });
  });
  it("treats an unusable url as absent, not as a bad result", () => {
    for (const url of [null, "", "javascript:x", 5, undefined]) {
      const result = parseDeckResult({ slug: "talk", url, version: 1 });
      expect(result, String(url)).toEqual({ slug: "talk", version: 1 });
      expect(result && "url" in result).toBe(false);
    }
    expect(parseDeckResult({ slug: "talk", version: 0 })).toEqual({ slug: "talk" });
    expect(parseDeckResult({ slug: "talk", version: 1.5 })).toEqual({ slug: "talk" });
  });
});
