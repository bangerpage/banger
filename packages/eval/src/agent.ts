import { runProcess, type OutputLimit } from "./proc.js";

export const LIMITS = {
  maxTurns: 100,
  maxBudgetUsd: 5,
  wallClockMs: 60 * 60_000,
  killGraceMs: 10_000,
  output: { agentStdoutBytes: 256 * 1024 * 1024, execStdoutBytes: 32 * 1024 * 1024, stderrTailChars: 64 * 1024, lineBytes: 8 * 1024 * 1024 },
  commandMs: { claudeVersion: 10_000, npmView: 60_000, npmInstall: 5 * 60_000, skillInstall: 60_000, check: 5 * 60_000, snap: 10 * 60_000 },
} as const;

export const ALLOWED_TOOLS = ["Read", "Write", "Edit", "Bash", "Glob", "Grep", "Skill"] as const;
// A permission rule cannot say "feedback send but not --dry-run", so sending is stopped by the guard hook instead.
export const DENIED_TOOLS = ["Bash(gh:*)"] as const;

export interface AgentInput {
  runDir: string;
  prompt: string;
  model: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  /** Gets each stdout line as it arrives, without its newline. Must not throw. */
  onStdoutLine: (line: string) => void;
}

export interface AgentOutput {
  /** Only the end of stderr. */
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  durationSec: number;
  outputLimit: OutputLimit | null;
  leftoverProcesses: boolean;
}

export type AgentRunner = (input: AgentInput) => Promise<AgentOutput>;

export function buildClaudeArgs(opts: { model: string; prompt: string }): string[] {
  return [
    "-p",
    opts.prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    opts.model,
    "--tools",
    ALLOWED_TOOLS.join(","),
    "--allowedTools",
    ALLOWED_TOOLS.join(" "),
    "--disallowedTools",
    ...DENIED_TOOLS,
    // Keeps the developer's CLAUDE.md and personal skills out; --strict-mcp-config drops the claude.ai connectors.
    "--setting-sources",
    "project",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--max-turns",
    String(LIMITS.maxTurns),
    "--max-budget-usd",
    String(LIMITS.maxBudgetUsd),
  ];
}

export const CREDENTIAL_NAMES = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"] as const;

const BASE_NAMES = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TERM", "LANG", "LANGUAGE", "TZ", "TMPDIR", "XDG_CACHE_HOME"];
const BASE_PATTERNS = [/^LC_/];
const NET_NAMES = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
];
const NPM_NAMES = new Set(["npm_config_registry", "npm_config_cache", "npm_config_proxy", "npm_config_https_proxy", "npm_config_userconfig"]);
const CHROME_NAMES = ["PLAYWRIGHT_BROWSERS_PATH", "BANGER_NO_SANDBOX"];

/** Copies the listed names (and the names matching a pattern) that `base` has; nothing else of `base` comes along. */
function pick(base: NodeJS.ProcessEnv, names: readonly string[], patterns: readonly RegExp[] = []): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (names.includes(name) || patterns.some((p) => p.test(name))) env[name] = value;
  }
  return env;
}

function withRunDir(env: NodeJS.ProcessEnv, base: NodeJS.ProcessEnv, runDir: string): NodeJS.ProcessEnv {
  // Pointing the platform at a closed port makes `feedback send --via inbox` fail to connect.
  env.BANGER_HOST = "http://127.0.0.1:9";
  env.BANGER_NO_UPDATE_CHECK = "1";
  env.TMPDIR = `${runDir}/.tmp`;
  env.XDG_CONFIG_HOME = `${runDir}/.config`;
  // .shim comes first so gh/open/xdg-open resolve to refusals, then the run dir's banger hides any global one.
  env.PATH = `${runDir}/.shim:${runDir}/node_modules/.bin:${base.PATH ?? ""}`;
  env.GH_CONFIG_DIR = `${runDir}/.config/gh`;
  return env;
}

/** npm, `claude --version`, `banger skill install` and the guard probe: no credentials. */
export function setupEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = pick(base, [...BASE_NAMES, ...NET_NAMES], BASE_PATTERNS);
  for (const [name, value] of Object.entries(base)) {
    if (value !== undefined && NPM_NAMES.has(name.toLowerCase())) env[name] = value;
  }
  return env;
}

/** `claude -p`: the only stage that gets a credential. */
export function generateEnv(base: NodeJS.ProcessEnv, runDir: string, configDir: { dir: string; perRun: boolean }): NodeJS.ProcessEnv {
  const env = pick(base, [...BASE_NAMES, ...NET_NAMES, ...CHROME_NAMES, "CLAUDE_CODE_OAUTH_TOKEN"], BASE_PATTERNS);
  if ((base.ANTHROPIC_API_KEY ?? "") !== "") env.ANTHROPIC_API_KEY = base.ANTHROPIC_API_KEY;
  withRunDir(env, base, runDir);
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
  // A subscription's credentials are tied to its config dir, so it is only moved when an API key does the signing in.
  if (configDir.perRun) env.CLAUDE_CONFIG_DIR = configDir.dir;
  else if (base.CLAUDE_CONFIG_DIR !== undefined) env.CLAUDE_CONFIG_DIR = base.CLAUDE_CONFIG_DIR;
  return env;
}

/** `banger check` and `banger snap` open what the AI wrote in a browser: no credentials. */
export function gradeEnv(base: NodeJS.ProcessEnv, runDir: string): NodeJS.ProcessEnv {
  return withRunDir(pick(base, [...BASE_NAMES, ...NET_NAMES, ...CHROME_NAMES], BASE_PATTERNS), base, runDir);
}

export const runClaude: AgentRunner = async (input) => {
  const started = Date.now();
  const result = await runProcess("claude", buildClaudeArgs({ model: input.model, prompt: input.prompt }), {
    cwd: input.runDir,
    env: input.env,
    timeoutMs: LIMITS.wallClockMs,
    killGraceMs: LIMITS.killGraceMs,
    stdoutLimitBytes: LIMITS.output.agentStdoutBytes,
    stderrTailChars: LIMITS.output.stderrTailChars,
    lines: { onLine: input.onStdoutLine, maxLineBytes: LIMITS.output.lineBytes },
    signal: input.signal,
  });
  return {
    stderr: result.stderr,
    exitCode: result.code,
    timedOut: result.timedOut,
    aborted: result.aborted,
    durationSec: Math.round((Date.now() - started) / 100) / 10,
    outputLimit: result.outputLimit,
    leftoverProcesses: result.leftoverProcesses,
  };
};
