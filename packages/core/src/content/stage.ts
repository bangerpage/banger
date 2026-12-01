export type StageState = "lit" | "faded" | "hidden";
export type Pending = "hide" | "fade";

/** Same values and order as the `pending` of `bang-list`. */
export const PENDING_VALUES = ["hide", "fade"] as const;

/** `"1-2|4"` -> `[["1-2"], ["4"]]`; null when the value is missing or blank. An empty stage stays `[]`. */
export function parseStages(value: string | null): string[][] | null {
  if (value === null || value.trim() === "") return null;
  return value.split("|").map((stage) => stage.split(/[\s,]+/).filter((token) => token !== ""));
}

/** The stage shown at `frameStep`: 0 before the first one, `count` once the last is reached. Without `first`, always the last. */
export function stageOf(frameStep: number, first: number | undefined, count: number): number {
  return first === undefined ? count : Math.min(Math.max(frameStep - first + 1, 0), count);
}

/** The `frameStep` at which the last stage is shown; 0 when there is nothing to step through. */
export function stepsOf(first: number | undefined, count: number): number {
  return first === undefined || count === 0 ? 0 : first + count - 1;
}

/** State of each index `0..count-1` at `stage`; indices named by no stage are context and are never hidden. */
export function stageStates(
  count: number,
  stages: readonly ReadonlySet<number>[],
  stage: number,
  pending: Pending,
): StageState[] {
  if (stages.length === 0) return Array.from({ length: count }, () => "lit");
  const named = new Set<number>();
  for (const s of stages) for (const i of s) named.add(i);
  const now = stage === 0 ? new Set<number>() : (stages[stage - 1] ?? new Set<number>());
  const reached = new Set<number>();
  for (const s of stages.slice(0, stage)) for (const i of s) reached.add(i);
  return Array.from({ length: count }, (_, i): StageState => {
    if (now.has(i)) return "lit";
    if (!named.has(i)) return stage === 0 ? "lit" : "faded";
    if (reached.has(i)) return "faded";
    return pending === "hide" ? "hidden" : "faded";
  });
}

/** An edge is lit only when both ends are, hidden when either end is, and faded otherwise. */
export function edgeState(a: StageState, b: StageState): StageState {
  if (a === "lit" && b === "lit") return "lit";
  if (a === "hidden" || b === "hidden") return "hidden";
  return "faded";
}
