import { runProcess } from "./proc.js";

export const LIMITS = {
  maxTurns: 100,
  maxBudgetUsd: 5,
  wallClockMs: 60 * 60_000,
  killGraceMs: 10_000,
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
}

export interface AgentOutput {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  durationSec: number;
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

export function buildAgentEnv(base: NodeJS.ProcessEnv, runDir: string, configDir: { dir: string; perRun: boolean }): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const name of Object.keys(env)) {
    if (name === "CLAUDE_CODE_OAUTH_TOKEN") continue;
    if (name.startsWith("CLAUDE_CODE_") || name.startsWith("GH_")) delete env[name];
  }
  for (const name of ["CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT", "AI_AGENT", "BANGER_TOKEN", "GITHUB_TOKEN", "GH_TOKEN", "GH_ENTERPRISE_TOKEN"]) {
    delete env[name];
  }
  // Pointing the platform at a closed port makes `feedback send --via inbox` fail to connect.
  env.BANGER_HOST = "http://127.0.0.1:9";
  env.BANGER_NO_UPDATE_CHECK = "1";
  env.TMPDIR = `${runDir}/.tmp`;
  env.XDG_CONFIG_HOME = `${runDir}/.config`;
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
  // .shim comes first so gh/open/xdg-open resolve to refusals, then the run dir's banger hides any global one.
  env.PATH = `${runDir}/.shim:${runDir}/node_modules/.bin:${base.PATH ?? ""}`;
  env.GH_CONFIG_DIR = `${runDir}/.config/gh`;
  // A subscription's credentials are tied to its config dir, so it is only moved when an API key does the signing in.
  if (configDir.perRun) env.CLAUDE_CONFIG_DIR = configDir.dir;
  return env;
}

export const runClaude: AgentRunner = async (input) => {
  const started = Date.now();
  const result = await runProcess("claude", buildClaudeArgs({ model: input.model, prompt: input.prompt }), {
    cwd: input.runDir,
    env: input.env,
    timeoutMs: LIMITS.wallClockMs,
    killGraceMs: LIMITS.killGraceMs,
    signal: input.signal,
  });
  return {
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.code,
    timedOut: result.timedOut,
    aborted: result.aborted,
    durationSec: Math.round((Date.now() - started) / 100) / 10,
  };
};
