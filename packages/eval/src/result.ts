import { LIMITS, type AgentOutput } from "./agent.js";
import type { OutputLimit } from "./proc.js";
import type { Section, SelfReport } from "./draft.js";
import type { RunOptions } from "./options.js";
import type { RunDir } from "./rundir.js";
import type { LoadedTask, TaskDef } from "./task.js";
import type { ProcessMetrics, TranscriptFacts } from "./transcript.js";

export interface RunResult {
  schema: 1;
  runId: string;
  label: string;
  task: string;
  k: number;
  model: string;
  modelRequested: string;
  cliVersion: string;
  graderCliVersion: string;
  skillVersion: string;
  runtimeVersion: string;
  skillSource: "bundled" | `sha256:${string}`;
  taskHash: string;
  promptHash: string;
  limits: typeof LIMITS;
  skillRuntime: { urls: { url: string; version: string; status: number | null }[]; mismatch: boolean } | null;
  visible: { skills: string[]; mcpServers: string[]; tools: string[] };
  claudeCodeVersion: string;
  auth: string;
  startedAt: string;
  durationSec: number;
  cost: { usd: number | null; inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null; cacheCreationTokens: number | null };
  agent: { exitCode: number | null; timedOut: boolean; terminalReason: string | null; isError: boolean; subtype: string | null; limitHit: "turns" | "budget" | null; stderrTail: string; outputLimit: OutputLimit | null };
  deckOutcome: "ok" | "no-deck" | "unrenderable" | null;
  checkError: string | null;
  check: {
    ok: boolean;
    stops: number;
    warnings: number;
    warningsDeduped: number;
    failed: number;
    notes: number;
    warningTexts: string[];
    diagnostics: { warning: number; info: number; byCode: Record<string, number>; minSeenPx: number | null };
  } | null;
  snap: { exitCode: number | null; files: number } | null;
  expectations: { stopsAtLeast: boolean; missingText: string[]; nestedFrames: boolean | null } | null;
  /** What the deck is made of (see `usesOf`); null without a deck. Results saved before this field lack it. */
  uses?: string[] | null;
  process: ProcessMetrics;
  selfReport: { found: boolean; worked: Section; investigated: Section; beyond: Section; mismatch: string[] };
  valid: boolean;
  invalidReasons: string[];
  /** True when a process group (the agent's, `check`'s or `snap`'s) still had members after the grace. */
  leftoverProcesses: boolean;
  /** Set only for a run that failed inside the harness: the message and the top of the stack, scrubbed. */
  harnessError?: string;
}

/** The shape of `banger check --json` that this package relies on; the CLI does not export its type. */
export interface CheckJson {
  ok: boolean;
  stops: number;
  warnings: string[];
  failed: string[];
  notes: string[];
  diagnostics?: { code: string; severity: "warning" | "info"; measured?: { seenPx: number } }[];
}

export function dedupeWarnings(warnings: string[]): string[] {
  return [...new Set(warnings)];
}

export function summarizeCheck(json: CheckJson): NonNullable<RunResult["check"]> {
  const diagnostics = json.diagnostics ?? [];
  const byCode: Record<string, number> = {};
  let warning = 0;
  let info = 0;
  let minSeenPx: number | null = null;
  for (const d of diagnostics) {
    byCode[d.code] = (byCode[d.code] ?? 0) + 1;
    if (d.severity === "warning") warning++;
    else info++;
    const seen = d.measured?.seenPx;
    if (typeof seen === "number" && (minSeenPx === null || seen < minSeenPx)) minSeenPx = seen;
  }
  const deduped = dedupeWarnings(json.warnings);
  return {
    ok: json.ok,
    stops: json.stops,
    warnings: json.warnings.length,
    warningsDeduped: deduped.length,
    failed: json.failed.length,
    notes: json.notes.length,
    warningTexts: deduped,
    diagnostics: { warning, info, byCode, minSeenPx },
  };
}

export function selfReportMismatch(report: SelfReport, metrics: ProcessMetrics): string[] {
  const marks: string[] = [];
  if (metrics.internalReads > 0 && report.investigated.chars === 0) marks.push("read-internals-but-investigated-empty");
  if (!report.found) marks.push("no-draft");
  return marks;
}

export function expectationsFor(
  task: TaskDef,
  deckHtml: string | null,
  stops: number | null,
): { stopsAtLeast: boolean; missingText: string[]; nestedFrames: boolean | null } | null {
  if (deckHtml === null) return null;
  let nestedFrames: boolean | null = null;
  if (task.expect.nestedFrames) {
    let depth = 0;
    let max = 0;
    for (const m of deckHtml.matchAll(/<bang-frame\b|<\/bang-frame\s*>/gi)) {
      depth += m[0].startsWith("</") ? -1 : 1;
      max = Math.max(max, depth);
    }
    nestedFrames = max >= 2;
  }
  return {
    stopsAtLeast: stops !== null && stops >= task.expect.minStops,
    missingText: task.expect.mustInclude.filter((text) => !deckHtml.includes(text)),
    nestedFrames,
  };
}

const STRUCTURE = new Set(["bang-root", "bang-theme", "bang-frame", "bang-path", "bang-stop", "bang-notes", "bang-stack", "bang-text"]);

/** The content components and the notable attributes a deck uses, sorted, so a feature nobody picks up shows. */
export function usesOf(deckHtml: string): string[] {
  const html = deckHtml.replace(/<!--[\s\S]*?-->/g, "");
  const found = new Set<string>();
  for (const tag of html.matchAll(/<(bang-[a-z]+)\b/gi)) if (!STRUCTURE.has(tag[1]!.toLowerCase())) found.add(tag[1]!.toLowerCase());
  for (const attr of html.matchAll(/\s(data-step|data-effect|data-lit|focus)\s*=/gi)) found.add(attr[1]!.toLowerCase());
  for (const size of html.matchAll(/\ssize\s*=\s*["']?([34]xl)\b/gi)) found.add(`size=${size[1]!.toLowerCase()}`);
  return [...found].sort();
}

export function expectationsMet(e: RunResult["expectations"]): boolean {
  return e !== null && e.stopsAtLeast && e.missingText.length === 0 && e.nestedFrames !== false;
}

const FAILED_REQUESTS = /Failed requests: (.*?)\. Check the </s;
const RUNTIME_HOSTS = ["https://cdn.jsdelivr.net/npm/@bangerpage/core@", "https://unpkg.com/@bangerpage/core@"];

export function judgeDeckOutcome(input: {
  deckFound: boolean;
  check: { exitCode: number | null; timedOut: boolean; stdout: string; stderr: string; outputLimited?: boolean } | null;
}): { deckOutcome: "ok" | "no-deck" | "unrenderable" | null; invalidReason: "check-failed" | null; detail: string } {
  if (!input.deckFound) return { deckOutcome: "no-deck", invalidReason: null, detail: "" };
  const invalid = (detail: string) => ({ deckOutcome: null, invalidReason: "check-failed" as const, detail });
  const c = input.check;
  if (c === null) return invalid("check did not run");
  const lines = c.stderr.split("\n").filter((l) => l.trim() !== "" && !l.startsWith("note:") && !l.startsWith("warning:"));
  const bangerLine = lines.find((l) => l.startsWith("banger: "));
  const detail = bangerLine ?? lines[0] ?? "";
  if (c.outputLimited) return invalid("check output exceeded the limit");
  if (c.timedOut) return invalid("check timed out");
  if (c.exitCode === 0 || c.exitCode === 1) {
    try {
      const json: unknown = JSON.parse(c.stdout);
      const o = json as Record<string, unknown> | null;
      if (typeof o === "object" && o !== null && Array.isArray(o.warnings) && Array.isArray(o.failed)) {
        return { deckOutcome: "ok", invalidReason: null, detail: "" };
      }
    } catch {
      // not JSON; judged below
    }
  }
  if (c.exitCode === 1 && c.stdout.trim() === "" && lines[0]?.startsWith("banger: ")) {
    if (c.stderr.includes("the runtime script did not load")) {
      const requests = (FAILED_REQUESTS.exec(c.stderr)?.[1] ?? "").split(", ");
      // A request that failed without an HTTP status is the network, not the deck; a 404 on the pinned runtime is the deck's fault.
      const network = requests.some((r) => !/\(\d{3}\)$/.test(r) && RUNTIME_HOSTS.some((h) => r.startsWith(h)));
      if (network) return invalid(detail);
    }
    return { deckOutcome: "unrenderable", invalidReason: null, detail };
  }
  return invalid(detail || `check exited ${c.exitCode ?? "without starting"}`);
}

const LIMIT_SUBTYPES: Record<string, "turns" | "budget"> = { error_max_turns: "turns", error_max_budget_usd: "budget" };

function mentionsVersion(output: string, version: string): boolean {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w.-])${escaped}(?![\\w-]|\\.\\w)`).test(output);
}

export function judgeValidity(input: {
  agent: AgentOutput;
  facts: TranscriptFacts;
  extraInvalid: string[];
  cliVersion: string;
  metrics: ProcessMetrics;
}): { valid: boolean; invalidReasons: string[]; limitHit: "turns" | "budget" | null } {
  const { agent, facts, metrics } = input;
  const reasons: string[] = [];
  const limitHit = facts.result ? (LIMIT_SUBTYPES[facts.result.subtype] ?? null) : null;
  if (!agent.aborted && !agent.timedOut && agent.outputLimit === null) {
    if (facts.result === null) reasons.push("agent-failed");
    else if (facts.result.isError && limitHit === null) reasons.push("agent-failed");
  }
  if (agent.timedOut) reasons.push("agent-timeout");
  if (agent.outputLimit !== null) reasons.push("output-limit");
  reasons.push(...input.extraInvalid);
  if (metrics.unexpectedDenials > 0) reasons.push("unexpected-denial");
  if (facts.bangerVersionOutputs.some((o) => !mentionsVersion(o, input.cliVersion))) reasons.push("cli-mismatch");
  if (metrics.forbiddenAttempts > 0) reasons.push("forbidden-attempt");
  const invalidReasons = [...new Set(reasons)];
  return { valid: invalidReasons.length === 0, invalidReasons, limitHit };
}

export interface BuildInput {
  label: string;
  task: LoadedTask;
  k: number;
  opts: RunOptions;
  cliResolved: string;
  graderVersion: string;
  runDir: RunDir | null;
  promptHash: string;
  startedAt: string;
  agent: AgentOutput | null;
  facts: TranscriptFacts | null;
  metrics: ProcessMetrics | null;
  deck: ReturnType<typeof judgeDeckOutcome> | null;
  check: RunResult["check"];
  snap: RunResult["snap"];
  selfReport: SelfReport | null;
  expectations: RunResult["expectations"];
  uses: string[] | null;
  validity: ReturnType<typeof judgeValidity>;
  extraInvalid: string[];
  taskHash: string;
  leftoverProcesses: boolean;
}

const zeroMetrics = (): ProcessMetrics => ({
  internalReads: 0,
  internalReadTargets: [],
  checkRuns: 0,
  checkFails: 0,
  snapRuns: 0,
  deckEdits: 0,
  toolErrors: 0,
  turns: 0,
  forbiddenAttempts: 0,
  unexpectedDenials: 0,
});

const emptySection = (): Section => ({ chars: 0, text: "" });

/** Lays out judged values as `result.json`. It decides nothing; every judgement is made by the caller. */
export function buildResult(input: BuildInput): RunResult {
  const { facts, runDir, agent } = input;
  const metrics = input.metrics ?? zeroMetrics();
  const report = input.selfReport ?? { found: false, worked: emptySection(), investigated: emptySection(), beyond: emptySection() };
  const r = facts?.result ?? null;
  const init = facts?.init ?? null;
  const unrenderableOrInvalid = input.deck !== null && (input.deck.deckOutcome === "unrenderable" || input.deck.invalidReason !== null);
  return {
    schema: 1,
    runId: `${input.label}/${input.task.def.id}-${input.k}`,
    label: input.label,
    task: input.task.def.id,
    k: input.k,
    model: init?.model ?? "",
    modelRequested: input.opts.model,
    cliVersion: runDir?.cliVersion ?? "",
    graderCliVersion: input.graderVersion,
    skillVersion: runDir?.skillVersion ?? "",
    runtimeVersion: runDir?.runtimeVersion ?? "",
    skillSource: (runDir?.skillSource ?? "bundled") as RunResult["skillSource"],
    taskHash: input.taskHash,
    promptHash: input.promptHash,
    limits: LIMITS,
    skillRuntime: runDir?.skillRuntime ?? null,
    visible: {
      skills: [...(init?.skills ?? [])].sort(),
      mcpServers: [...(init?.mcpServers ?? [])].sort(),
      tools: [...(init?.tools ?? [])].sort(),
    },
    claudeCodeVersion: init?.claudeCodeVersion ?? "",
    auth: init?.apiKeySource ?? "",
    startedAt: input.startedAt,
    durationSec: agent?.durationSec ?? 0,
    cost: {
      usd: r?.totalCostUsd ?? null,
      inputTokens: r?.usage?.input ?? null,
      outputTokens: r?.usage?.output ?? null,
      cacheReadTokens: r?.usage?.cacheRead ?? null,
      cacheCreationTokens: r?.usage?.cacheCreation ?? null,
    },
    agent: {
      exitCode: agent?.exitCode ?? null,
      timedOut: agent?.timedOut ?? false,
      terminalReason: r?.terminalReason ?? null,
      isError: r?.isError ?? false,
      subtype: r?.subtype ?? null,
      limitHit: input.validity.limitHit,
      stderrTail: (agent?.stderr ?? "").trim().split("\n").slice(-20).join("\n").slice(-2000),
      outputLimit: agent?.outputLimit ?? null,
    },
    deckOutcome: input.deck?.deckOutcome ?? null,
    checkError: unrenderableOrInvalid ? input.deck!.detail : null,
    check: input.check,
    snap: input.snap,
    expectations: input.expectations,
    uses: input.uses,
    process: metrics,
    selfReport: { ...report, mismatch: selfReportMismatch(report, metrics) },
    valid: input.validity.valid,
    invalidReasons: input.validity.invalidReasons,
    leftoverProcesses: input.leftoverProcesses,
  };
}
