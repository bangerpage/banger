#!/usr/bin/env node
// Pulls the data: URIs out of an HTML file so the rest can be read, and so the deck can point at real files.
// Usage: node extract-data-uris.mjs <source.html> <out-dir> [--min-bytes N]
// Writes <out-dir>/source.stripped.html, with every data: URI of at least N decoded bytes (default 2048) replaced by
// a relative path, and the files under images/, fonts/, media/ or assets/. Identical URIs share one file.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TYPES = {
  "image/png": ["images", "png"],
  "image/jpeg": ["images", "jpg"],
  "image/jpg": ["images", "jpg"],
  "image/gif": ["images", "gif"],
  "image/webp": ["images", "webp"],
  "image/avif": ["images", "avif"],
  "image/svg+xml": ["images", "svg"],
  "font/woff2": ["fonts", "woff2"],
  "font/woff": ["fonts", "woff"],
  "application/font-woff": ["fonts", "woff"],
  "application/font-woff2": ["fonts", "woff2"],
  "font/ttf": ["fonts", "ttf"],
  "font/otf": ["fonts", "otf"],
  "audio/mpeg": ["media", "mp3"],
  "audio/wav": ["media", "wav"],
  "video/mp4": ["media", "mp4"],
  "video/webm": ["media", "webm"],
};

/** Where the URI starting at `start` ends: at the quote or parenthesis that opened it, else at whitespace or `>`. */
function uriEnd(text, start) {
  const before = text[start - 1];
  const close = before === '"' || before === "'" || before === "`" ? before : before === "(" ? ")" : null;
  let i = start;
  while (i < text.length) {
    const c = text[i];
    if (close ? c === close : /[\s>"'`)]/.test(c)) break;
    i++;
  }
  return i;
}

function decode(uri) {
  const comma = uri.indexOf(",");
  if (comma < 0) return null;
  const meta = uri.slice(5, comma).toLowerCase();
  const payload = uri.slice(comma + 1);
  const mime = meta.split(";")[0] || "text/plain";
  try {
    const bytes = meta.split(";").includes("base64")
      ? Buffer.from(payload.replace(/\s+/g, ""), "base64")
      : Buffer.from(decodeURIComponent(payload), "utf8");
    return { mime, bytes };
  } catch {
    return null;
  }
}

/** Returns the HTML with large data: URIs replaced by relative paths, and the files to write. */
export function extractDataUris(html, { minBytes = 2048 } = {}) {
  const files = new Map();
  const counters = {};
  let out = "";
  let pos = 0;
  const pattern = /data:[a-z]+\/[a-z0-9.+-]+[;,]/gi;
  for (let m = pattern.exec(html); m; m = pattern.exec(html)) {
    const start = m.index;
    if (start < pos) continue;
    const end = uriEnd(html, start);
    const uri = html.slice(start, end);
    const decoded = decode(uri);
    if (!decoded || decoded.bytes.length < minBytes) continue;
    const hash = createHash("sha256").update(decoded.bytes).digest("hex");
    let file = files.get(hash);
    if (!file) {
      const [dir, ext] = TYPES[decoded.mime] ?? ["assets", "bin"];
      counters[dir] = (counters[dir] ?? 0) + 1;
      const name = `${dir === "images" ? "img" : dir === "fonts" ? "font" : dir === "media" ? "media" : "asset"}-${String(counters[dir]).padStart(2, "0")}.${ext}`;
      file = { path: `${dir}/${name}`, mime: decoded.mime, bytes: decoded.bytes, uses: 0 };
      files.set(hash, file);
    }
    file.uses++;
    out += html.slice(pos, start) + file.path;
    pos = end;
    pattern.lastIndex = end;
  }
  out += html.slice(pos);
  return { html: out, files: [...files.values()] };
}

function main(argv) {
  const args = [...argv];
  let minBytes = 2048;
  const flag = args.indexOf("--min-bytes");
  if (flag >= 0) {
    minBytes = Number(args[flag + 1]);
    args.splice(flag, 2);
  }
  if (args.length !== 2 || !Number.isFinite(minBytes)) {
    process.stderr.write("usage: node extract-data-uris.mjs <source.html> <out-dir> [--min-bytes N]\n");
    return 2;
  }
  const [source, outDir] = args.map((a) => resolve(a));
  const html = readFileSync(source, "utf8");
  const result = extractDataUris(html, { minBytes });
  for (const file of result.files) {
    mkdirSync(join(outDir, file.path, ".."), { recursive: true });
    writeFileSync(join(outDir, file.path), file.bytes);
  }
  const stripped = join(outDir, "source.stripped.html");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(stripped, result.html);
  const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
  process.stdout.write(`${basename(source)}: ${kb(Buffer.byteLength(html))} -> ${kb(Buffer.byteLength(result.html))} (${stripped})\n`);
  for (const file of result.files) {
    process.stdout.write(`  ${file.path}  ${file.mime}  ${kb(file.bytes.length)}  used ${file.uses}x\n`);
  }
  if (result.files.length === 0) process.stdout.write("  no data: URI of at least the minimum size\n");
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
