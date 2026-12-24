import { selectorOf } from "./element.js";
import { inLanguage } from "./language.js";
import { findPenTarget } from "./pen-target.js";

function dataStep(el: Element): number | null {
  if (!el.hasAttribute("data-step")) return null;
  const n = Number(el.getAttribute("data-step"));
  return Number.isFinite(n) ? n : null;
}

/** The step at which `el` is shown, worked out from attributes alone (the check opens a deck at its last step, so the DOM cannot tell). */
export function revealStep(el: Element, frame: Element): number {
  let step = 0;
  for (let node: Element | null = el; node && node !== frame; node = node.parentElement) {
    step = Math.max(step, dataStep(node) ?? 0);
    const list = node.parentElement;
    if (node.localName === "li" && list?.localName === "bang-list" && list.parentElement?.localName !== "bang-list") {
      // A fading list shows every item from the start, so its step does not delay them.
      if (list.getAttribute("pending") === "fade") continue;
      const raw = list.getAttribute("step") ?? "";
      const first = Number(raw);
      if (!/^\d{1,3}$/.test(raw.trim()) || first < 1) continue;
      const index = [...list.children].filter((c) => c.localName === "li" && inLanguage(c)).indexOf(node);
      if (index >= 0) step = Math.max(step, first + index);
    }
  }
  return step;
}

/** Mistakes in how each `bang-pen` is placed or aimed. Reads only; never changes the DOM. */
export function penWarnings(root: Element): string[] {
  const out: string[] = [];
  for (const pen of root.querySelectorAll("bang-pen")) {
    if (!inLanguage(pen)) continue;
    const sel = selectorOf(pen);
    const found = findPenTarget(pen);
    const id = pen.getAttribute("target")?.trim() ?? "";
    if (found.kind === "misplaced") out.push(`${sel}: <bang-pen> must be a direct child of a bang-frame; nothing is drawn`);
    else if (found.kind === "no-id") {
      out.push(`${sel}: <bang-pen> needs target="..." with the id of an element in the same frame; nothing is drawn`);
    } else if (found.kind === "missing") {
      out.push(`${sel}: target="${id}" does not match any element in frame "${found.frame.id || selectorOf(found.frame)}"; nothing is drawn`);
    } else if (found.kind === "roadmap-part") {
      out.push(
        `${sel}: target="${id}" is a lane, plan or period of a bang-roadmap, which a mark cannot point at; nothing is drawn. Point at the bang-roadmap itself, or fade the other plans with data-lit`,
      );
    } else if (found.kind === "in-child") {
      out.push(
        `${sel}: target="${id}" is inside the child frame "${found.child.id || selectorOf(found.child)}"; a bang-pen marks only the content of its own frame, so put one inside that frame`,
      );
    } else {
      const penStep = dataStep(pen) ?? 0;
      const targetStep = revealStep(found.el, found.frame);
      if (penStep < targetStep) {
        out.push(
          `${sel}: the mark appears at step ${penStep} but target="${id}" appears at step ${targetStep}; add data-step="${targetStep}" to the bang-pen`,
        );
      }
    }
  }
  return out;
}
