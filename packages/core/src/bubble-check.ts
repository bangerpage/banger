import { parsePoint, parseSpot } from "./bubble-geometry.js";
import type { BangBubble } from "./content/bubble.js";
import { selectorOf } from "./element.js";
import { OVERFLOW_TOLERANCE_PX, overflowOf } from "./free-check.js";
import { inLanguage } from "./language.js";
import { revealStep } from "./pen-check.js";
import { findInFrame } from "./pen-target.js";
import { isRoadmapPart } from "./content/roadmap-parts.js";

/** Mistakes in how each `bang-bubble` is placed or aimed. Call after the balloons are measured. Reads only; never changes the DOM. */
export function bubbleWarnings(root: Element): string[] {
  const out: string[] = [];
  for (const bubble of root.querySelectorAll<BangBubble>("bang-bubble")) {
    if (!inLanguage(bubble)) continue;
    const sel = selectorOf(bubble);
    const frame = bubble.closest<HTMLElement>("bang-frame");
    if (!frame) {
      out.push(`${sel}: <bang-bubble> must be inside a bang-frame; it is not drawn as a balloon`);
      continue;
    }
    const raw = (name: string) => bubble.getAttribute(name);
    if (raw("at") !== null) {
      if (!parsePoint(raw("at"))) out.push(`${sel}: at="${raw("at")}" is not "x,y" in px; the balloon sits in the layout instead`);
      else if (bubble.parentElement !== frame) {
        out.push(`${sel}: a bang-bubble with at="..." must be a direct child of its bang-frame, so that the px count from the frame's top left`);
      }
    }
    if (raw("box") !== null && !parsePoint(raw("box"))) out.push(`${sel}: box="${raw("box")}" is not "width,height" in px; ignoring it`);
    if (raw("from-at") !== null && !parseSpot(raw("from-at"))) {
      out.push(`${sel}: from-at="${raw("from-at")}" is not "x%,y%" from 0% to 100%; the tail ends at the near edge instead`);
    }

    const width = frame.offsetWidth;
    if (width > 0 && parsePoint(raw("at"))) {
      const outer = frame.getBoundingClientRect();
      const over = overflowOf(outer, bubble.getBoundingClientRect(), outer.width / width);
      const most = Math.max(over.x, over.y);
      if (most > OVERFLOW_TOLERANCE_PX) out.push(`${sel}: the balloon passes the edge of the frame by ${most}px and is cut off; move at="..." or use a smaller size`);
    }

    const id = raw("from")?.trim() ?? "";
    if (id === "") {
      if (raw("from-at") !== null) out.push(`${sel}: from-at has no effect without from="..."`);
      continue;
    }
    const found = findInFrame(frame, id, { skip: bubble });
    const name = frame.id || selectorOf(frame);
    if (found.kind === "missing") out.push(`${sel}: from="${id}" does not match any element in frame "${name}"; the balloon has no tail`);
    else if (found.kind === "ok" && isRoadmapPart(found.el)) {
      out.push(`${sel}: from="${id}" is a lane, plan or period of a bang-roadmap, which a balloon cannot point at, so it has no tail; give the bang-roadmap an id and point at it instead`);
    } else if (found.kind === "in-child") {
      out.push(`${sel}: from="${id}" is inside the child frame "${found.child.id || selectorOf(found.child)}"; put the bang-bubble inside that frame`);
    } else {
      const step = revealStep(bubble, frame);
      const speakerStep = revealStep(found.el, frame);
      if (step < speakerStep) {
        out.push(`${sel}: the balloon appears at step ${step} but from="${id}" appears at step ${speakerStep}; add data-step="${speakerStep}" to the bang-bubble`);
      } else if (bubble.tailCovered) {
        out.push(`${sel}: the balloon covers the point of from="${id}" its tail should reach, so no tail is drawn; move the balloon or set from-at`);
      }
    }
  }
  return out;
}
