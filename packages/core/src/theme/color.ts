export interface Rgb {
  r: number;
  g: number;
  b: number;
}

const HEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** Accepts `#RGB` and `#RRGGBB` only. */
export function parseHex(value: string): Rgb | null {
  const match = HEX.exec(value);
  if (!match) return null;
  let hex = match[1];
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join("");
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

export function toHex({ r, g, b }: Rgb): string {
  const part = (n: number) => Math.round(n).toString(16).padStart(2, "0");
  return `#${part(r)}${part(g)}${part(b)}`.toUpperCase();
}

export function relativeLuminance({ r, g, b }: Rgb): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * APCA lightness contrast (Lc) of `text` on `background`: positive for dark text on a light ground, negative for
 * light text on a dark one. WCAG 2 ratios favour dark text on saturated orange and red even where light text reads
 * better; APCA follows perception there.
 */
export function apcaContrast(text: Rgb, background: Rgb): number {
  const y = ({ r, g, b }: Rgb) => {
    const raw = 0.2126729 * (r / 255) ** 2.4 + 0.7151522 * (g / 255) ** 2.4 + 0.072175 * (b / 255) ** 2.4;
    return raw < 0.022 ? raw + (0.022 - raw) ** 1.414 : raw;
  };
  const yt = y(text);
  const yb = y(background);
  if (Math.abs(yb - yt) < 0.0005) return 0;
  if (yb > yt) {
    const s = (yb ** 0.56 - yt ** 0.57) * 1.14;
    return s < 0.1 ? 0 : (s - 0.027) * 100;
  }
  const s = (yb ** 0.65 - yt ** 0.62) * 1.14;
  return s > -0.1 ? 0 : (s + 0.027) * 100;
}

/** Linear interpolation per 8-bit channel from `from` (t = 0) to `toward` (t = 1). */
export function mix(from: Rgb, toward: Rgb, t: number): Rgb {
  const channel = (a: number, b: number) => Math.round(a + (b - a) * t);
  return { r: channel(from.r, toward.r), g: channel(from.g, toward.g), b: channel(from.b, toward.b) };
}

/**
 * The first `mix(from, toward, t)` (t from 0 to 1 in steps of 0.01) whose lowest contrast against
 * `against` is at least `min`; `toward` when none does. Mixing is not monotonic, so no bisection.
 */
export function shiftUntil(from: Rgb, toward: Rgb, against: Rgb[], min: number): Rgb {
  for (let step = 0; step <= 100; step++) {
    const candidate = mix(from, toward, step / 100);
    if (Math.min(...against.map((c) => contrastRatio(candidate, c))) >= min) return candidate;
  }
  return toward;
}

/**
 * How far apart two colours are in hue and saturation alone, as the distance on the a/b plane of OKLab: 0 between greys,
 * about 0.15 between a clear yellow and white. The luminance contrast of such a pair can be near 1.
 */
export function chromaDistance(x: Rgb, y: Rgb): number {
  const ab = ({ r, g, b }: Rgb) => {
    const [lr, lg, lb] = [r, g, b].map((v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    return [1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  };
  const [xa, xb] = ab(x);
  const [ya, yb] = ab(y);
  return Math.hypot(xa - ya, xb - yb);
}
