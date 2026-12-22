import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EvalError } from "./errors.js";
import { expectationsMet, type RunResult } from "./result.js";

const checkValue = (r: RunResult, read: (c: NonNullable<RunResult["check"]>) => number | null): number | null => (r.deckOutcome === "ok" && r.check ? read(r.check) : null);

export const METRICS: readonly { key: string; read: (r: RunResult) => number | null }[] = [
  { key: "warningsDeduped", read: (r) => checkValue(r, (c) => c.warningsDeduped) },
  { key: "warnings", read: (r) => checkValue(r, (c) => c.warnings) },
  { key: "failed", read: (r) => checkValue(r, (c) => c.failed) },
  { key: "diagWarning", read: (r) => checkValue(r, (c) => c.diagnostics.warning) },
  { key: "diagInfo", read: (r) => checkValue(r, (c) => c.diagnostics.info) },
  // The smallest size a reader sees: smaller is harder to read, so a "lower" verdict here is a regression.
  { key: "minSeenPx", read: (r) => checkValue(r, (c) => c.diagnostics.minSeenPx) },
  { key: "checkRuns", read: (r) => r.process.checkRuns },
  { key: "checkFails", read: (r) => r.process.checkFails },
  { key: "snapRuns", read: (r) => r.process.snapRuns },
  { key: "deckEdits", read: (r) => r.process.deckEdits },
  { key: "internalReads", read: (r) => r.process.internalReads },
  { key: "toolErrors", read: (r) => r.process.toolErrors },
  { key: "turns", read: (r) => r.process.turns },
  { key: "costUsd", read: (r) => r.cost.usd },
  { key: "durationSec", read: (r) => r.durationSec },
];

export interface Stat {
  n: number;
  median: number;
  min: number;
  max: number;
}
export type Verdict = "B higher" | "B lower" | "no clear change" | "n<3";
export interface MetricRow {
  key: string;
  a: Stat | null;
  b: Stat | null;
  verdict: Verdict;
}
export type DeckOutcomeCounts = { ok: number; "no-deck": number; unrenderable: number; n: number; expectationsMet: number };
export interface TaskComparison {
  task: string;
  rows: MetricRow[];
  deckOutcomeA: DeckOutcomeCounts;
  deckOutcomeB: DeckOutcomeCounts;
  invalidA: Record<string, number>;
  invalidB: Record<string, number>;
  limitHitsA: number;
  limitHitsB: number;
  /** Per feature, how many of the valid runs that recorded their features used it. */
  uses: { feature: string; a: string; b: string }[];
}

export function loadResultSet(resultsDir: string, label: string): RunResult[] {
  const dir = join(resultsDir, label);
  if (!existsSync(dir)) return [];
  const out: RunResult[] = [];
  for (const name of readdirSync(dir).sort()) {
    const file = join(dir, name, "result.json");
    if (name.startsWith(".") || !existsSync(file)) continue;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as RunResult;
    if (parsed.schema !== 1) throw new EvalError(2, `${file} has schema ${String(parsed.schema)}; only schema 1 can be compared`);
    out.push(parsed);
  }
  return out;
}

function statOf(values: number[]): Stat | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((x, y) => x - y);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return { n: sorted.length, median, min: sorted[0]!, max: sorted.at(-1)! };
}

function verdictOf(a: Stat | null, b: Stat | null): Verdict {
  if (!a || !b || a.n < 3 || b.n < 3) return "n<3";
  if (a.max < b.min) return "B higher";
  if (b.max < a.min) return "B lower";
  return "no clear change";
}

function counts(runs: RunResult[]): DeckOutcomeCounts {
  const c: DeckOutcomeCounts = { ok: 0, "no-deck": 0, unrenderable: 0, n: runs.length, expectationsMet: 0 };
  for (const r of runs) {
    if (r.deckOutcome) c[r.deckOutcome]++;
    if (r.deckOutcome === "ok" && expectationsMet(r.expectations)) c.expectationsMet++;
  }
  return c;
}

function invalidCounts(runs: RunResult[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of runs) for (const reason of r.invalidReasons) out[reason] = (out[reason] ?? 0) + 1;
  return out;
}

/** Counted, not judged: with a few runs a feature that drops to 0 is a hint to look at the decks. */
function useRows(a: RunResult[], b: RunResult[]): TaskComparison["uses"] {
  const lists = (runs: RunResult[]) => runs.flatMap((r) => (r.uses ? [r.uses] : []));
  const [la, lb] = [lists(a), lists(b)];
  const share = (runs: string[][], feature: string) => `${runs.filter((uses) => uses.includes(feature)).length}/${runs.length}`;
  return distinct([...la, ...lb].flat()).map((feature) => ({ feature, a: share(la, feature), b: share(lb, feature) }));
}

const distinct = (values: string[]): string[] => [...new Set(values)].sort();
const sorted = (values: string[]): string => JSON.stringify([...values].sort());

export function compareSets(a: RunResult[], b: RunResult[], opts: { force: boolean }): { refusals: string[]; notices: string[]; marks: string[]; tasks: TaskComparison[] } {
  const ranA = a.filter((r) => r.model !== "");
  const ranB = b.filter((r) => r.model !== "");
  if (ranA.length === 0 || ranB.length === 0) throw new EvalError(2, `nothing to compare: no run of ${ranA.length === 0 ? "A" : "B"} reached the agent`);

  // These decide what the AI could use and how decks were counted, so a difference would make the numbers incomparable.
  const stoppers: [string, (r: RunResult) => string][] = [
    ["model", (r) => r.model],
    ["graderCliVersion", (r) => r.graderCliVersion],
    ["visible skills", (r) => sorted(r.visible.skills)],
    ["visible mcpServers", (r) => sorted(r.visible.mcpServers)],
    ["visible tools", (r) => sorted(r.visible.tools)],
  ];
  let refusals: string[] = [];
  for (const [name, read] of stoppers) {
    const inA = distinct(ranA.map(read));
    const inB = distinct(ranB.map(read));
    if (inA.length > 1) refusals.push(`${name} is mixed within A: ${inA.join(" | ")}`);
    if (inB.length > 1) refusals.push(`${name} is mixed within B: ${inB.join(" | ")}`);
    if (inA.length === 1 && inB.length === 1 && inA[0] !== inB[0]) refusals.push(`${name} differs: A: ${inA[0]} / B: ${inB[0]}`);
  }

  const marks: string[] = [];
  const markers: [string, (r: RunResult) => string][] = [
    ["cliVersion (builder)", (r) => r.cliVersion],
    ["taskHash", (r) => r.taskHash],
    ["promptHash", (r) => r.promptHash],
    ["limits", (r) => JSON.stringify(r.limits)],
    ["claudeCodeVersion", (r) => r.claudeCodeVersion],
  ];
  for (const [name, read] of markers) {
    const inA = distinct(a.map(read).filter((v) => v !== ""));
    const inB = distinct(b.map(read).filter((v) => v !== ""));
    if (inA.join("\n") !== inB.join("\n")) marks.push(`${name}: A: ${inA.join(", ")} / B: ${inB.join(", ")}`);
  }

  const notices: string[] = [];
  if (opts.force && refusals.length > 0) {
    notices.push(...refusals.map((r) => `forced: ${r}`));
    refusals = [];
  }

  const names = (rs: RunResult[]) => new Set(rs.map((r) => r.task));
  const taskA = names(a);
  const taskB = names(b);
  for (const t of distinct([...taskA, ...taskB])) {
    if (!taskA.has(t)) notices.push(`task ${t} has runs only in B; not compared`);
    if (!taskB.has(t)) notices.push(`task ${t} has runs only in A; not compared`);
  }

  const tasks: TaskComparison[] = distinct([...taskA].filter((t) => taskB.has(t))).map((task) => {
    const ra = a.filter((r) => r.task === task);
    const rb = b.filter((r) => r.task === task);
    const va = ra.filter((r) => r.valid);
    const vb = rb.filter((r) => r.valid);
    const rows = METRICS.map(({ key, read }): MetricRow => {
      const sa = statOf(va.map(read).filter((v): v is number => v !== null));
      const sb = statOf(vb.map(read).filter((v): v is number => v !== null));
      return { key, a: sa, b: sb, verdict: verdictOf(sa, sb) };
    });
    return {
      task,
      rows,
      deckOutcomeA: counts(va),
      deckOutcomeB: counts(vb),
      invalidA: invalidCounts(ra.filter((r) => !r.valid)),
      invalidB: invalidCounts(rb.filter((r) => !r.valid)),
      limitHitsA: va.filter((r) => r.agent.limitHit !== null).length,
      limitHitsB: vb.filter((r) => r.agent.limitHit !== null).length,
      uses: useRows(va, vb),
    };
  });
  return { refusals, notices, marks, tasks };
}

const fmt = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(2));
const statText = (s: Stat | null): string => (s ? `${fmt(s.median)} [${fmt(s.min)}-${fmt(s.max)}] (n=${s.n})` : "- (n=0)");
const outcomeText = (c: DeckOutcomeCounts, key: "ok" | "no-deck" | "unrenderable" | "expectationsMet"): string => `${c[key]}/${c.n}`;
const reasonText = (r: Record<string, number>): string => (Object.keys(r).length === 0 ? "none" : Object.entries(r).map(([k, n]) => `${k} x${n}`).join(", "));

export function renderComparison(r: ReturnType<typeof compareSets>, labels: { a: string; b: string }): string {
  const out: string[] = [`A: ${labels.a}`, `B: ${labels.b}`];
  for (const notice of r.notices) out.push(`notice: ${notice}`);
  for (const mark of r.marks) out.push(`mark: ${mark}`);
  for (const t of r.tasks) {
    out.push("", `== ${t.task} ==`);
    for (const row of t.rows) {
      const changed = row.verdict === "B higher" || row.verdict === "B lower" ? " changed" : "";
      out.push(`  ${row.key.padEnd(16)} A: ${statText(row.a)}   B: ${statText(row.b)}   ${row.verdict}${changed}`);
    }
    for (const [label, key] of [["ok", "ok"], ["no-deck", "no-deck"], ["unrenderable", "unrenderable"], ["expectations met", "expectationsMet"]] as const) {
      out.push(`  ${label.padEnd(16)} A: ${outcomeText(t.deckOutcomeA, key)}   B: ${outcomeText(t.deckOutcomeB, key)}`);
    }
    out.push(`  invalid runs     A: ${reasonText(t.invalidA)}   B: ${reasonText(t.invalidB)}`);
    out.push(`  limit hits       A: ${t.limitHitsA}   B: ${t.limitHitsB}`);
    for (const u of t.uses) out.push(`  uses ${u.feature.padEnd(13)} A: ${u.a}   B: ${u.b}`);
  }
  return `${out.join("\n")}\n`;
}
