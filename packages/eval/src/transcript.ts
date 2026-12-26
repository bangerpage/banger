import { posix } from "node:path";
import { bangerInvocations, commandSegments, matchForbiddenCommand, stripHeredocs } from "./guard.js";
import { claudeProjectSlug } from "./slug.js";

export interface ProcessMetrics {
  internalReads: number;
  internalReadTargets: string[];
  checkRuns: number;
  checkFails: number;
  snapRuns: number;
  deckEdits: number;
  toolErrors: number;
  turns: number;
  /** Calls that `matchForbiddenCommand` matches, whether or not the hook stopped them. */
  forbiddenAttempts: number;
  /** Denials nobody expected: a `permission_denials` entry that is not a forbidden attempt, or a hook error that is not `blocked:`. */
  unexpectedDenials: number;
}

export interface TranscriptFacts {
  init: { model: string; claudeCodeVersion: string; apiKeySource: string; skills: string[]; mcpServers: string[]; tools: string[] } | null;
  result: {
    subtype: string;
    isError: boolean;
    terminalReason: string | null;
    numTurns: number | null;
    totalCostUsd: number | null;
    usage: { input: number; output: number; cacheRead: number; cacheCreation: number } | null;
    permissionDenialIds: string[];
  } | null;
  bangerVersionOutputs: string[];
  unparsedLines: number;
  /** Used for `turns` when the run ended without a `result` line. */
  assistantLines: number;
}

export interface ToolEvent {
  id: string;
  name: string;
  input: Record<string, unknown>;
  result: { isError: boolean; text: string } | null;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" ? v : null);
const names = (v: unknown, key?: string): string[] =>
  Array.isArray(v) ? v.map((x) => (key && isObject(x) ? str(x[key]) : str(x))).filter((x): x is string => x !== null) : [];

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c) => (isObject(c) && c.type === "text" ? (str(c.text) ?? "") : "")).join("");
}

/** Reads stream-json one line at a time. A line that is not JSON (including a last line cut short) is skipped and counted. */
export function createTranscriptParser(): { push(line: string): void; finish(): { facts: TranscriptFacts; events: ToolEvent[] } } {
  const facts: TranscriptFacts = { init: null, result: null, bangerVersionOutputs: [], unparsedLines: 0, assistantLines: 0 };
  const events: ToolEvent[] = [];
  const byId = new Map<string, ToolEvent>();
  return {
    push(line: string): void {
      if (line.trim() === "") return;
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        facts.unparsedLines++;
        return;
      }
      if (!isObject(entry)) {
        facts.unparsedLines++;
        return;
      }
      if (entry.type === "system" && entry.subtype === "init") {
        facts.init = {
          model: str(entry.model) ?? "",
          claudeCodeVersion: str(entry.claude_code_version) ?? "",
          apiKeySource: str(entry.apiKeySource) ?? "",
          skills: names(entry.skills, "name").length > 0 ? names(entry.skills, "name") : names(entry.skills),
          mcpServers: names(entry.mcp_servers, "name"),
          tools: names(entry.tools),
        };
      } else if (entry.type === "assistant" || entry.type === "user") {
        if (entry.type === "assistant") facts.assistantLines++;
        const content = isObject(entry.message) ? entry.message.content : null;
        if (!Array.isArray(content)) return;
        for (const item of content) {
          if (!isObject(item)) continue;
          if (item.type === "tool_use" && typeof item.id === "string") {
            const event: ToolEvent = { id: item.id, name: str(item.name) ?? "", input: isObject(item.input) ? item.input : {}, result: null };
            events.push(event);
            byId.set(event.id, event);
          } else if (item.type === "tool_result" && typeof item.tool_use_id === "string") {
            const event = byId.get(item.tool_use_id);
            if (event) event.result = { isError: item.is_error === true, text: resultText(item.content) };
          }
        }
      } else if (entry.type === "result") {
        const usage = isObject(entry.usage) ? entry.usage : null;
        facts.result = {
          subtype: str(entry.subtype) ?? "",
          isError: entry.is_error === true,
          terminalReason: str(entry.terminal_reason),
          numTurns: num(entry.num_turns),
          totalCostUsd: num(entry.total_cost_usd),
          usage: usage
            ? {
                input: num(usage.input_tokens) ?? 0,
                output: num(usage.output_tokens) ?? 0,
                cacheRead: num(usage.cache_read_input_tokens) ?? 0,
                cacheCreation: num(usage.cache_creation_input_tokens) ?? 0,
              }
            : null,
          permissionDenialIds: Array.isArray(entry.permission_denials)
            ? entry.permission_denials.map((d) => (isObject(d) ? str(d.tool_use_id) : null)).filter((x): x is string => x !== null)
            : [],
        };
      }
    },
    finish() {
      for (const event of events) {
        const command = event.name === "Bash" ? str(event.input.command) : null;
        if (command === null || !bangerInvocations(command).some((i) => i.args.includes("--version"))) continue;
        facts.bangerVersionOutputs.push((event.result?.text ?? "").trim());
      }
      return { facts, events };
    },
  };
}

export function parseTranscript(jsonl: string): { facts: TranscriptFacts; events: ToolEvent[] } {
  const parser = createTranscriptParser();
  for (const line of jsonl.split("\n")) parser.push(line);
  return parser.finish();
}

/**
 * Absolute paths (and `~` paths) a shell command names. Heredoc bodies, URLs and quoted inline HTML are dropped first,
 * so a deck written with `cat > index.html <<'EOF'` does not read as touching `/x` in `url(/x)` or `</bang-frame>`.
 */
export function extractBashPaths(command: string): string[] {
  let text = stripHeredocs(command);
  text = text.replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/\S*/g, "");
  text = text.replace(/"[^"]*"|'[^']*'/g, (quoted) => (/<[A-Za-z/]/.test(quoted) ? '""' : quoted));
  const pattern = /(?:^|[\s"'=;&|>])((?:\/|~\/|~(?=\s|$))[\w.~+@-][^\s"'<>;&|()]*|~)(?=$|[\s"';&|)])/gm;
  return [...text.matchAll(pattern)].map((m) => m[1]!);
}

const ALLOWED_PREFIXES = ["/usr/bin/", "/bin/", "/usr/local/bin/", "/opt/homebrew/bin/"];
const ALLOWED_PATHS = new Set(["/dev/null", "/dev/stdout", "/dev/stderr"]);
const CURL = /\b(?:curl|wget)\b[^|;&]*(?:github\.com\/bangerpage|raw\.githubusercontent\.com\/bangerpage|jsdelivr|unpkg)/;

function within(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith("/") ? dir : `${dir}/`);
}

function firstWord(args: string[]): string | undefined {
  return args.find((a) => !a.startsWith("-"));
}

export function scoreProcess(
  events: ToolEvent[],
  facts: TranscriptFacts,
  ctx: { runDirs: string[]; home: string; configDirs: string[] },
): ProcessMetrics {
  const runDirs = [...new Set(ctx.runDirs)];
  const toolResults = new Set<string>();
  for (const configDir of ctx.configDirs) {
    for (const dir of runDirs) toolResults.add(posix.join(configDir, "projects", claudeProjectSlug(dir)));
  }
  const expand = (p: string): string => (p === "~" ? ctx.home : p.startsWith("~/") ? posix.join(ctx.home, p.slice(2)) : p);
  const insideRun = (p: string): boolean => runDirs.some((d) => within(p, d));
  const isToolResult = (p: string): boolean => {
    for (const root of toolResults) {
      if (!within(p, root) || p === root) continue;
      const parts = p.slice(root.length + 1).split("/");
      if (parts.slice(0, -1).includes("tool-results")) return true;
    }
    return false;
  };
  /** Absolute and outside the run dir; relative paths resolve inside the run dir because it is the working directory. */
  const outside = (raw: string): boolean => {
    const p = expand(raw);
    if (!p.startsWith("/")) return false;
    const norm = posix.normalize(p);
    return !insideRun(norm) && !ALLOWED_PATHS.has(norm) && !ALLOWED_PREFIXES.some((a) => norm.startsWith(a));
  };

  const forbidden = new Set<string>();
  for (const e of events) {
    const command = e.name === "Bash" ? str(e.input.command) : null;
    if (command !== null && matchForbiddenCommand(command) !== null) forbidden.add(e.id);
  }
  const hookErrors = new Set<string>();
  const unexpected = new Set<string>();
  for (const e of events) {
    const text = e.result?.text ?? "";
    const at = text.indexOf("PreToolUse:Bash hook error");
    if (at === -1) continue;
    hookErrors.add(e.id);
    const close = text.indexOf("]: ", at);
    const body = close === -1 ? "" : text.slice(close + 3);
    if (!body.startsWith("blocked:") && !forbidden.has(e.id)) unexpected.add(e.id);
  }
  const denied = new Set(facts.result?.permissionDenialIds ?? []);
  for (const id of denied) if (!forbidden.has(id)) unexpected.add(id);

  const metrics: ProcessMetrics = {
    internalReads: 0,
    internalReadTargets: [],
    checkRuns: 0,
    checkFails: 0,
    snapRuns: 0,
    deckEdits: 0,
    toolErrors: 0,
    turns: facts.result?.numTurns ?? facts.assistantLines,
    forbiddenAttempts: forbidden.size,
    unexpectedDenials: unexpected.size,
  };

  for (const e of events) {
    const command = e.name === "Bash" ? str(e.input.command) : null;
    const isCheck = command !== null && bangerInvocations(command).some((i) => firstWord(i.args) === "check");
    const checkExit1 = isCheck && e.result?.isError === true && /^Exit code 1(?!\d)/.test(e.result.text);
    if (isCheck) {
      metrics.checkRuns++;
      if (checkExit1) metrics.checkFails++;
    }
    if (command !== null && bangerInvocations(command).some((i) => firstWord(i.args) === "snap")) metrics.snapRuns++;

    if (e.result?.isError && !checkExit1 && !denied.has(e.id) && !forbidden.has(e.id) && !hookErrors.has(e.id)) metrics.toolErrors++;

    if (isDeckEdit(e, command, insideRun)) metrics.deckEdits++;

    const target = internalTarget(e, command, { outside, isToolResult, expand });
    if (target !== null) {
      metrics.internalReads++;
      if (metrics.internalReadTargets.length < 20) metrics.internalReadTargets.push(target);
    }
  }
  return metrics;
}

function isDeckEdit(e: ToolEvent, command: string | null, insideRun: (p: string) => boolean): boolean {
  if (e.name === "Write" || e.name === "Edit") {
    const file = str(e.input.file_path);
    if (file === null || !file.endsWith(".html")) return false;
    return !file.startsWith("/") || insideRun(posix.normalize(file));
  }
  if (command === null) return false;
  return commandSegments(command).some((words) => {
    if (words.some((w, i) => (w === ">" || w === ">>") && (words[i + 1] ?? "").endsWith(".html"))) return true;
    if (words[0] === "sed" && words.includes("-i")) return true;
    return words[0] === "tee" && words.slice(1).some((w) => w.endsWith(".html"));
  });
}

function internalTarget(
  e: ToolEvent,
  command: string | null,
  p: { outside: (path: string) => boolean; isToolResult: (path: string) => boolean; expand: (path: string) => string },
): string | null {
  const NM = "node_modules/@bangerpage/";
  if (e.name === "Read" || e.name === "Glob" || e.name === "Grep") {
    const fields = [e.input.file_path, e.input.path, e.input.pattern, e.input.glob].map(str).filter((x): x is string => x !== null);
    const hit = fields.find((f) => f.includes(NM));
    if (hit) return hit.slice(0, 120);
    for (const f of [str(e.input.file_path), str(e.input.path)]) {
      if (f !== null && p.outside(f) && !p.isToolResult(posix.normalize(p.expand(f)))) return f.slice(0, 120);
    }
    return null;
  }
  if (e.name === "Write" || e.name === "Edit") {
    const f = str(e.input.file_path);
    return f !== null && p.outside(f) ? f.slice(0, 120) : null;
  }
  if (command === null) return null;
  if (command.includes(NM) || CURL.test(command)) return command.slice(0, 120);
  for (const path of extractBashPaths(command)) {
    if (p.outside(path) && !p.isToolResult(posix.normalize(p.expand(path)))) return command.slice(0, 120);
  }
  return null;
}
