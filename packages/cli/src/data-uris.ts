import { createHash } from "node:crypto";

const TYPES: Record<string, [dir: string, ext: string]> = {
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

const PREFIX: Record<string, string> = { images: "img", fonts: "font", media: "media", assets: "asset" };

export interface ExtractedFile {
  /** Relative to the deck folder, such as `images/img-01.png`. */
  path: string;
  mime: string;
  bytes: Buffer;
  /** How many places in the HTML now point at this file. */
  uses: number;
}

/** A quote written as a character reference, as in `style="background:url(&quot;data:...&quot;)"`. */
const QUOTE_REFERENCE = /&(?:quot|apos|#0*3[49]|#x0*2[27]);$/i;

const NAMED_REFERENCES: Record<string, string> = { quot: '"', apos: "'", amp: "&", lt: "<", gt: ">" };

function decodeReferences(value: string): string {
  return value.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(quot|apos|amp|lt|gt));/gi, (whole, dec?: string, hex?: string, name?: string) => {
    if (name) return NAMED_REFERENCES[name.toLowerCase()] as string;
    const code = dec ? Number(dec) : parseInt(hex as string, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

type Ranges = ReadonlyArray<readonly [start: number, end: number]>;

function rangesOf(text: string, pattern: RegExp, group: number): Ranges {
  return [...text.matchAll(pattern)].flatMap((m) => {
    const range = m.indices?.[group];
    return range ? [range] : [];
  });
}

const within = (ranges: Ranges, at: number) => ranges.some(([start, end]) => at >= start && at < end);

/** Where the URI starting at `start` ends: at the quote or parenthesis that opened it, else at whitespace or `>`. */
function uriEnd(text: string, start: number, inSrcset: boolean): number {
  if (inSrcset) {
    // HTML ends a candidate's URL at whitespace, and its trailing commas are not part of it.
    let end = start;
    while (end < text.length && !/[\s"']/.test(text[end] as string)) end++;
    while (text[end - 1] === ",") end--;
    return end;
  }
  const reference = QUOTE_REFERENCE.exec(text.slice(Math.max(0, start - 10), start))?.[0];
  if (reference) {
    const end = text.indexOf(reference, start);
    if (end >= 0) return end;
  }
  const before = text[start - 1];
  const close = before === '"' || before === "'" || before === "`" ? before : before === "(" ? ")" : null;
  let i = start;
  while (i < text.length) {
    const c = text[i] as string;
    if (close ? c === close : /[\s>"'`)]/.test(c)) break;
    i++;
  }
  return i;
}

function decode(uri: string): { mime: string; bytes: Buffer } | null {
  const comma = uri.indexOf(",");
  if (comma < 0) return null;
  const meta = uri.slice(5, comma).toLowerCase().split(";");
  const payload = uri.slice(comma + 1);
  const mime = meta[0] || "text/plain";
  try {
    const bytes = meta.includes("base64")
      ? Buffer.from(payload.replace(/\s+/g, ""), "base64")
      : Buffer.from(decodeURIComponent(payload), "utf8");
    return { mime, bytes };
  } catch {
    return null;
  }
}

/** The HTML with every data: URI of at least `minBytes` decoded bytes replaced by a relative path; identical URIs share one file. */
export function extractDataUris(html: string, { minBytes = 2048 }: { minBytes?: number } = {}): { html: string; files: ExtractedFile[] } {
  const files = new Map<string, ExtractedFile>();
  const counters: Record<string, number> = {};
  let out = "";
  let pos = 0;
  const pattern = /data:[a-z]+\/[a-z0-9.+-]+[;,]/gi;
  // Character references are not decoded inside <style> and <script>.
  const rawText = rangesOf(html, /<(style|script)\b[^>]*>([\s\S]*?)<\/\1\s*>/dgi, 2);
  const srcsets = rangesOf(html, /\s(?:image)?srcset\s*=\s*(["'])([\s\S]*?)\1/dgi, 2);
  for (let m = pattern.exec(html); m; m = pattern.exec(html)) {
    const start = m.index;
    const end = uriEnd(html, start, within(srcsets, start));
    const uri = html.slice(start, end);
    const decoded = decode(within(rawText, start) ? uri : decodeReferences(uri));
    if (!decoded || decoded.bytes.length < minBytes) continue;
    const hash = createHash("sha256").update(decoded.bytes).digest("hex");
    let file = files.get(hash);
    if (!file) {
      const [dir, ext] = TYPES[decoded.mime] ?? ["assets", "bin"];
      counters[dir] = (counters[dir] ?? 0) + 1;
      file = { path: `${dir}/${PREFIX[dir]}-${String(counters[dir]).padStart(2, "0")}.${ext}`, mime: decoded.mime, bytes: decoded.bytes, uses: 0 };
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
