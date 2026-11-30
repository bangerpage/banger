import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildAgentEnv, buildClaudeArgs, runClaude } from "./agent.js";

describe("buildClaudeArgs", () => {
  it("returns the flags in order", () => {
    expect(buildClaudeArgs({ model: "sonnet", prompt: "make a deck" })).toEqual([
      "-p",
      "make a deck",
      "--output-format",
      "stream-json",
      "--verbose",
      "--model",
      "sonnet",
      "--tools",
      "Read,Write,Edit,Bash,Glob,Grep,Skill",
      "--allowedTools",
      "Read Write Edit Bash Glob Grep Skill",
      "--disallowedTools",
      "Bash(gh:*)",
      "--setting-sources",
      "project",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--max-turns",
      "100",
      "--max-budget-usd",
      "5",
    ]);
    expect(buildClaudeArgs({ model: "sonnet", prompt: "x" }).join(" ")).not.toContain("feedback send");
  });
});

describe("buildAgentEnv", () => {
  const run = "/private/tmp/run";
  const base: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    HOME: "/Users/x",
    CLAUDECODE: "1",
    CLAUDE_CODE_SESSION_ID: "s",
    CLAUDE_CODE_OAUTH_TOKEN: "oauth",
    CLAUDE_CONFIG_DIR: "/Users/x/.claude",
    BANGER_TOKEN: "t",
    GH_TOKEN: "g",
    GITHUB_TOKEN: "g",
    GH_ENTERPRISE_TOKEN: "g",
    GH_HOST: "h",
    ANTHROPIC_API_KEY: "key",
    XDG_CACHE_HOME: "/cache",
    XDG_CONFIG_HOME: "/Users/x/.config",
    PLAYWRIGHT_BROWSERS_PATH: "/pw",
    BANGER_NO_SANDBOX: "1",
  };

  it("strips session, platform and gh variables and keeps credentials for claude", () => {
    const env = buildAgentEnv(base, run, { dir: "/Users/x/.claude", perRun: false });
    for (const name of ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "BANGER_TOKEN", "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GH_HOST"]) {
      expect(env[name], name).toBeUndefined();
    }
    expect(env).toMatchObject({
      CLAUDE_CODE_OAUTH_TOKEN: "oauth",
      ANTHROPIC_API_KEY: "key",
      HOME: "/Users/x",
      PLAYWRIGHT_BROWSERS_PATH: "/pw",
      BANGER_NO_SANDBOX: "1",
      BANGER_HOST: "http://127.0.0.1:9",
      TMPDIR: `${run}/.tmp`,
      XDG_CONFIG_HOME: `${run}/.config`,
      GH_CONFIG_DIR: `${run}/.config/gh`,
      XDG_CACHE_HOME: "/cache",
      PATH: `${run}/.shim:${run}/node_modules/.bin:/usr/bin:/bin`,
    });
  });

  it("moves the config dir into the run dir only when an API key signs in", () => {
    expect(buildAgentEnv(base, run, { dir: `${run}/.claude-config`, perRun: true }).CLAUDE_CONFIG_DIR).toBe(`${run}/.claude-config`);
    expect(buildAgentEnv(base, run, { dir: "/Users/x/.claude", perRun: false }).CLAUDE_CONFIG_DIR).toBe("/Users/x/.claude");
  });

  it("leaves XDG_CACHE_HOME unset when the base has none", () => {
    expect("XDG_CACHE_HOME" in buildAgentEnv({ PATH: "/bin" }, run, { dir: "d", perRun: false })).toBe(false);
  });
});

describe("runClaude", () => {
  it("ends the child on abort and resolves with aborted", async () => {
    const dir = mkdtempSync(join(tmpdir(), "eval-fake-claude-"));
    try {
      const fake = join(dir, "claude");
      writeFileSync(fake, `#!/bin/sh\nexec "${process.execPath}" -e "setTimeout(() => {}, 60000)"\n`);
      chmodSync(fake, 0o755);
      const controller = new AbortController();
      const pending = runClaude({
        runDir: dir,
        prompt: "x",
        model: "sonnet",
        env: { PATH: `${dir}:${process.env.PATH ?? ""}` },
        signal: controller.signal,
      });
      setTimeout(() => controller.abort(), 200);
      const out = await pending;
      expect(out.aborted).toBe(true);
      expect(out.timedOut).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
