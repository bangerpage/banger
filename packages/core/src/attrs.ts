interface AttrSource {
  getAttribute(name: string): string | null;
  localName?: string;
}

export const SIZES = ["xs", "s", "m", "l", "xl", "2xl"] as const;
/** For the few words that fill a frame: headings and the value of a `bang-stat` only. */
export const DISPLAY_SIZES = [...SIZES, "3xl", "4xl"] as const;
export const MOTIONS = ["smooth", "swift", "none"] as const;
export type Motion = (typeof MOTIONS)[number];
export const EFFECTS = ["rise", "slide-left", "slide-right", "pop"] as const;
export type Effect = (typeof EFFECTS)[number];
export const TONES = ["default", "muted", "accent"] as const;

const warned = new Set<string>();
const recorded = new Set<string>();
let owned = new WeakMap<Element, Map<string, string>>();

const stripPrefix = (message: string) => message.replace(/^\[banger\] /, "");

/**
 * Warns once per key so a re-render loop cannot flood the console. The message is also kept for `ready()`.
 * With `owner`, the key is looked up only among that element's warnings, and `ready()` reports it only when it passes
 * that element to `recordedWarnings` (so a chart in another language stays out of the report).
 */
export function warnOnce(key: string, message: string, owner?: Element): void {
  if (owner) {
    let mine = owned.get(owner);
    if (!mine) {
      mine = new Map();
      owned.set(owner, mine);
    }
    if (mine.has(key)) return;
    mine.set(key, stripPrefix(message));
    console.warn(message);
    return;
  }
  if (warned.has(key)) return;
  warned.add(key);
  recorded.add(stripPrefix(message));
  console.warn(message);
}

/** Every message `warnOnce` has printed on this page without an owner, plus those of `owners`, without the `[banger]` prefix. */
export function recordedWarnings(owners: Iterable<Element> = []): string[] {
  const out = new Set(recorded);
  for (const owner of owners) for (const message of owned.get(owner)?.values() ?? []) out.add(message);
  return [...out];
}

export function resetWarnings(): void {
  warned.clear();
  recorded.clear();
  owned = new WeakMap();
}

const tagOf = (el: AttrSource) => el.localName ?? "element";

export function pick<T extends string>(el: AttrSource, attr: string, allowed: readonly T[], fallback: T): T {
  const value = el.getAttribute(attr);
  if (value === null) return fallback;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  warnOnce(
    `${tagOf(el)}|${attr}|${value}`,
    `[banger] <${tagOf(el)} ${attr}="${value}"> is not one of: ${allowed.join(", ")}; using "${fallback}"`,
  );
  return fallback;
}

/** Like `pick`, but an absent or unknown value is `undefined` so the caller can fall back to something else. */
export function pickOptional<T extends string>(el: AttrSource, attr: string, allowed: readonly T[]): T | undefined {
  const value = el.getAttribute(attr);
  if (value === null) return undefined;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  warnOnce(
    `${tagOf(el)}|${attr}|${value}`,
    `[banger] <${tagOf(el)} ${attr}="${value}"> is not one of: ${allowed.join(", ")}; ignoring it`,
  );
  return undefined;
}

export function pickInt(el: AttrSource, attr: string, min: number, max: number, fallback: number): number {
  const value = el.getAttribute(attr);
  if (value === null) return fallback;
  const n = Number(value);
  if (/^-?\d+$/.test(value.trim()) && n >= min && n <= max) return n;
  warnOnce(
    `${tagOf(el)}|${attr}|${value}`,
    `[banger] <${tagOf(el)} ${attr}="${value}"> is not an integer from ${min} to ${max}; using ${fallback}`,
  );
  return fallback;
}

/** `"1:2"` -> `[1, 2]`; null unless the count matches and every value is at least 1. */
export function parseRatio(value: string, count: number): number[] | null {
  if (!/^\d+(:\d+)*$/.test(value)) return null;
  const parts = value.split(":").map(Number);
  if (parts.length !== count || parts.some((n) => n < 1)) return null;
  return parts;
}
