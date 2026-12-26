import { describe, expect, it } from "vitest";
import { extractDataUris } from "./data-uris.js";

const bytes = (n: number, fill = 1) => Buffer.alloc(n, fill);
const png = (n: number, fill = 1) => `data:image/png;base64,${bytes(n, fill).toString("base64")}`;

describe("extractDataUris in attributes", () => {
  it.each(["&quot;", "&#34;", "&#39;", "&apos;"])("ends a URI opened by %s at the same reference", (quote) => {
    const html = `<div style="background-image:url(${quote}${png(3000)}${quote});background-size:cover"></div>`;
    const result = extractDataUris(html);
    expect(result.html).toBe(`<div style="background-image:url(${quote}images/img-01.png${quote});background-size:cover"></div>`);
    expect(result.files[0]?.bytes.equals(bytes(3000))).toBe(true);
  });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg">${"<rect/>".repeat(400)}<text>&amp;</text></svg>`;

  it("decodes the character references of an attribute value before writing the file", () => {
    const value = svg.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    const result = extractDataUris(`<img src="data:image/svg+xml;utf8,${value}">`);
    expect(result.html).toBe('<img src="images/img-01.svg">');
    expect(result.files[0]?.bytes.toString("utf8")).toBe(svg);
  });

  it("leaves references as written inside <style>", () => {
    const result = extractDataUris(`<style>a{background:url('data:image/svg+xml;utf8,${svg}')}</style>`);
    expect(result.files[0]?.bytes.toString("utf8")).toBe(svg);
  });

  it("extracts every candidate of a srcset and keeps the descriptors", () => {
    const html = `<img srcset="${png(3000, 2)} 1x, ${png(3000, 3)} 2x"><source srcset='${png(3000, 4)}, small.png 2x'>`;
    const result = extractDataUris(html);
    expect(result.html).toBe(`<img srcset="images/img-01.png 1x, images/img-02.png 2x"><source srcset='images/img-03.png, small.png 2x'>`);
    expect(result.files.map((file) => file.bytes)).toEqual([bytes(3000, 2), bytes(3000, 3), bytes(3000, 4)]);
  });
});
