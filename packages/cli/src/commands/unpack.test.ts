import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractDataUris } from "../data-uris.js";
import { unpackHtml, runUnpack, STRIPPED } from "./unpack.js";

const png = (n: number, fill = 1) => Buffer.alloc(n, fill).toString("base64");

describe("extractDataUris", () => {
  it("replaces a large data: URI in quotes, in url() and unquoted, and shares one file for identical URIs", () => {
    const uri = `data:image/png;base64,${png(3000)}`;
    const html = `<img src="${uri}"><div style="background:url(${uri})"></div><img src=${uri}>`;
    const result = extractDataUris(html);
    expect(result.html).toBe('<img src="images/img-01.png"><div style="background:url(images/img-01.png)"></div><img src=images/img-01.png>');
    expect(result.files).toHaveLength(1);
    expect(result.files[0]).toMatchObject({ path: "images/img-01.png", mime: "image/png", uses: 3 });
    expect(result.files[0]?.bytes.length).toBe(3000);
  });

  it("keeps a URI under the minimum, sorts by type and numbers each folder", () => {
    const small = `data:image/png;base64,${png(10)}`;
    const html = [
      `<img src="${small}">`,
      `<img src="data:image/jpeg;base64,${png(3000, 2)}">`,
      `<img src="data:image/png;base64,${png(3000, 3)}">`,
      `<style>@font-face{src:url("data:font/woff2;base64,${png(3000, 4)}")}</style>`,
      `<a href="data:application/x-thing;base64,${png(3000, 5)}">x</a>`,
    ].join("");
    const result = extractDataUris(html);
    expect(result.html).toContain(small);
    expect(result.files.map((file) => file.path)).toEqual(["images/img-01.jpg", "images/img-02.png", "fonts/font-01.woff2", "assets/asset-01.bin"]);
    expect(extractDataUris(html, { minBytes: 1 }).files).toHaveLength(5);
  });

  it("decodes a percent-encoded SVG", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg">${"<rect/>".repeat(400)}</svg>`;
    const result = extractDataUris(`<img src='data:image/svg+xml,${encodeURIComponent(svg)}'>`);
    expect(result.html).toBe("<img src='images/img-01.svg'>");
    expect(result.files[0]?.bytes.toString("utf8")).toBe(svg);
  });
});

describe("unpackHtml", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "banger-unpack-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("writes the stripped copy and the files into a new folder and reports them", () => {
    const source = join(dir, "slides.html");
    writeFileSync(source, `<img src="data:image/png;base64,${png(3000)}">`);
    const lines = unpackHtml({ source, dir: join(dir, "talk"), cwd: dir });
    expect(readFileSync(join(dir, "talk", STRIPPED), "utf8")).toBe('<img src="images/img-01.png">');
    expect(readFileSync(join(dir, "talk/images/img-01.png")).length).toBe(3000);
    expect(lines[0]).toMatch(/^slides\.html: [\d.]+ KB -> 0\.0 KB \(talk\/source\.stripped\.html\)$/);
    expect(lines[1]).toBe("  images/img-01.png  image/png  2.9 KB  used 1x");
    expect(lines.at(-2)).toBe("This is not a Banger deck yet: source.stripped.html is the source to rebuild from.");
    expect(lines.at(-1)).toBe("Next, ask your agent to turn talk/source.stripped.html into a Banger deck (the skill's reference/bangerize.md has the steps).");
  });

  it("says when nothing was large enough", () => {
    const source = join(dir, "slides.html");
    writeFileSync(source, "<p>hi</p>");
    expect(unpackHtml({ source, dir: join(dir, "talk"), cwd: dir })[1]).toBe("  no data: URI of at least the minimum size");
  });

  it("refuses to overwrite files without --force, and overwrites with it", () => {
    const source = join(dir, "slides.html");
    writeFileSync(source, `<img src="data:image/png;base64,${png(3000)}">`);
    const talk = join(dir, "talk");
    unpackHtml({ source, dir: talk, cwd: dir });
    writeFileSync(join(talk, "images/img-01.png"), "mine");
    expect(() => unpackHtml({ source, dir: talk, cwd: dir })).toThrow(/talk\/source\.stripped\.html, talk\/images\/img-01\.png already exist; pass --force/);
    expect(readFileSync(join(talk, "images/img-01.png"), "utf8")).toBe("mine");
    unpackHtml({ source, dir: talk, cwd: dir, force: true });
    expect(readFileSync(join(talk, "images/img-01.png")).length).toBe(3000);
  });

  it.each([false, true])("does not write through a symbolic link, even one that leads nowhere (force: %s)", (force) => {
    const source = join(dir, "slides.html");
    writeFileSync(source, `<img src="data:image/png;base64,${png(3000)}">`);
    const talk = join(dir, "talk");
    mkdirSync(join(talk, "images"), { recursive: true });
    const outside = join(dir, "outside.png");
    symlinkSync(outside, join(talk, "images/img-01.png"));
    expect(() => unpackHtml({ source, dir: talk, cwd: dir, force })).toThrow(/talk\/images\/img-01\.png is a symbolic link/);
    expect(existsSync(outside)).toBe(false);
    expect(existsSync(join(talk, STRIPPED))).toBe(false);
  });

  it("does not write into a folder that is a symbolic link", () => {
    const source = join(dir, "slides.html");
    writeFileSync(source, `<img src="data:image/png;base64,${png(3000)}">`);
    const talk = join(dir, "talk");
    const outside = join(dir, "outside");
    mkdirSync(talk);
    mkdirSync(outside);
    symlinkSync(outside, join(talk, "images"));
    expect(() => unpackHtml({ source, dir: talk, cwd: dir, force: true })).toThrow(expect.objectContaining({ exitCode: 2 }));
    expect(existsSync(join(outside, "img-01.png"))).toBe(false);
  });

  it("stops with exit 2 on a source that is a folder", () => {
    expect(() => unpackHtml({ source: dir, dir: join(dir, "talk") })).toThrow(
      expect.objectContaining({ exitCode: 2, message: `not a file: ${dir}` }),
    );
  });

  it("stops with exit 2 when a file cannot be written", () => {
    const source = join(dir, "slides.html");
    writeFileSync(source, "<p>hi</p>");
    writeFileSync(join(dir, "talk"), "a file where the folder should be");
    expect(() => unpackHtml({ source, dir: join(dir, "talk") })).toThrow(expect.objectContaining({ exitCode: 2 }));
  });

  it("stops on a missing source with exit 2 and writes nothing", () => {
    expect(() => unpackHtml({ source: join(dir, "nope.html"), dir: join(dir, "talk") })).toThrow(expect.objectContaining({ exitCode: 2 }));
    expect(existsSync(join(dir, "talk"))).toBe(false);
  });
});

describe("runUnpack", () => {
  beforeEach(() => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });
  afterEach(() => vi.restoreAllMocks());

  it("needs a source and a folder, and a whole number for --min-bytes", async () => {
    await expect(runUnpack(["slides.html"])).rejects.toMatchObject({ exitCode: 2 });
    await expect(runUnpack(["a.html", "b", "c"])).rejects.toMatchObject({ exitCode: 2 });
    await expect(runUnpack(["a.html", "talk", "--min-bytes", "2k"])).rejects.toThrow(/invalid --min-bytes/);
    await expect(runUnpack(["a.html", "talk", "--lang", "ja"])).rejects.toMatchObject({ exitCode: 2 });
  });
});
