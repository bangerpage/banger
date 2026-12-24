const STRUCTURE = new Set(["bang-lane", "bang-plan", "bang-period"]);

/** A `bang-lane`, `bang-plan` or `bang-period`: data for a roadmap. */
export const isRoadmapStructure = (el: Element): boolean => STRUCTURE.has(el.localName);

/** A `bang-lane`, `bang-plan` or `bang-period`, or anything written inside one: data for a roadmap, never drawn by itself. */
export function isRoadmapPart(el: Element): boolean {
  for (let node: Element | null = el; node && node.localName !== "bang-root"; node = node.parentElement) {
    if (isRoadmapStructure(node)) return true;
  }
  return false;
}

/**
 * True when `el` sits in a branch a roadmap never draws: an ordinary element inside a `bang-lane`, `bang-plan` or
 * `bang-period`, or an ordinary element written directly inside a `bang-roadmap`, and everything below either.
 * Frames, stops and components found there are left out of the deck.
 */
export function inRoadmapSkip(el: Element): boolean {
  for (let node: Element | null = el; node; node = node.parentElement) {
    const parent: Element | null = node.parentElement;
    if (!parent || parent.localName === "bang-root") return false;
    if (isRoadmapStructure(node)) continue;
    if (isRoadmapStructure(parent) || parent.localName === "bang-roadmap") return true;
  }
  return false;
}
