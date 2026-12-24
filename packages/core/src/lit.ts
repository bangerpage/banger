import { selectorOf } from "./element.js";

export const LIT_MAX = 999;

export type LitRange = { from: number; to: number };

const SINGLE = /^\d{1,3}$/;
const RANGE = /^(\d{1,3})-(\d{1,3})$/;

/** Reads `data-lit`: `"n"` (n onwards) or `"n-m"` (n to m). Anything else is `null`. */
export function parseLit(value: string | null): LitRange | null {
  if (value === null) return null;
  const text = value.trim();
  if (SINGLE.test(text)) {
    const from = Number(text);
    return from <= LIT_MAX ? { from, to: Infinity } : null;
  }
  const m = RANGE.exec(text);
  if (!m) return null;
  const from = Number(m[1]);
  const to = Number(m[2]);
  return from <= to && to <= LIT_MAX ? { from, to } : null;
}

export function isLit(range: LitRange, step: number): boolean {
  return step >= range.from && step <= range.to;
}

/** The last step the range needs; the step that fades it again is not counted. */
export function litNeeded(range: LitRange): number {
  return Math.max(range.from, Number.isFinite(range.to) ? range.to : 0);
}

export function litWarnings(root: Element): string[] {
  const out: string[] = [];
  for (const el of root.querySelectorAll("[data-lit]")) {
    // roadmapWarnings explains data-lit on a period without repeating the value.
    if (el.localName === "bang-period") continue;
    if (el.localName === "bang-frame") {
      out.push(`${selectorOf(el)}: data-lit has no effect on a bang-frame; put it on the content inside`);
      continue;
    }
    const value = el.getAttribute("data-lit") ?? "";
    if (parseLit(value) === null) {
      out.push(
        `${selectorOf(el)}: data-lit="${value}" is not "n" or "n-m" (whole numbers from 0 to 999, n at most m); it is ignored and the element stays at full strength`,
      );
    }
  }
  return out;
}
