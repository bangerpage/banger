import { EFFECTS } from "./attrs.js";
import { selectorOf } from "./element.js";
import { inLanguage } from "./language.js";
import { findInFrame, findPenTarget } from "./pen-target.js";
import { isRoadmapPart, isRoadmapStructure } from "./content/roadmap-parts.js";

/** What the pose in `baseCss` applies to: a `data-effect` with a known value on a `data-step` element. */
const EFFECT_SELECTOR = EFFECTS.map((e) => `[data-effect="${e}"][data-step]`).join(", ");

/** Mistakes in how `data-effect` is written or what points at it. Reads only; never changes the DOM. */
export function effectWarnings(root: Element): string[] {
  const out: string[] = [];
  for (const el of root.querySelectorAll("[data-effect]")) {
    const sel = selectorOf(el);
    const value = el.getAttribute("data-effect") ?? "";
    if (isRoadmapStructure(el)) {
      out.push(`${sel}: data-effect has no effect on a ${el.localName}; a roadmap reveals lanes and plans with data-step only`);
    } else if (el.localName === "bang-pen") {
      out.push(`${sel}: data-effect has no effect on a bang-pen; the mark draws itself`);
    } else if (!(EFFECTS as readonly string[]).includes(value)) {
      out.push(`${sel}: data-effect="${value}" is not one of: ${EFFECTS.join(", ")}; the element only fades`);
    } else if (!el.hasAttribute("data-step")) {
      out.push(`${sel}: data-effect has no effect without data-step; add data-step="n" or remove data-effect`);
    }
  }
  for (const pen of root.querySelectorAll("bang-pen")) {
    if (!inLanguage(pen)) continue;
    const found = findPenTarget(pen);
    if (found.kind === "ok" && found.el.closest(EFFECT_SELECTOR)) {
      const id = pen.getAttribute("target")?.trim() ?? "";
      out.push(
        `${selectorOf(pen)}: target="${id}" is, or is inside, an element with data-effect; the mark is placed while that element is still moving, so put data-effect on another element`,
      );
    }
  }
  for (const stop of root.querySelectorAll("bang-path > bang-stop[focus]")) {
    const frameId = stop.getAttribute("frame");
    const id = stop.getAttribute("focus")?.trim();
    const frame = frameId ? [...root.querySelectorAll("bang-frame")].find((f) => f.id === frameId) : undefined;
    if (!frame || !id) continue;
    const found = findInFrame(frame, id, { intoChildren: true });
    if (found.kind === "ok" && !isRoadmapPart(found.el) && found.el.closest(EFFECT_SELECTOR)) {
      out.push(
        `${selectorOf(stop)}: focus="${id}" is, or is inside, an element with data-effect; the camera aims at it while it is still moving, so put data-effect on another element`,
      );
    }
  }
  return out;
}
