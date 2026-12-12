import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildClaudeArgs, generateEnv, gradeEnv, runClaude, setupEnv } from "./agent.js";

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

describe("stage environments", () => {
  const run = "/private/tmp/run";
  const sub = { dir: "/Users/x/.claude", perRun: false };
  const perRun = { dir: `${run}/.claude-config`, perRun: true };
  const base: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    HOME: "/Users/x",
    USER: "x",
    LANG: "en_US.UTF-8",
    LC_ALL: "C",
    CLAUDECODE: "1",
    CLAUDE_CODE_SESSION_ID: "s",
    CLAUDE_CODE_USE_BEDROCK: "1",
    CLAUDE_CODE_OAUTH_TOKEN: "oauth",
    CLAUDE_CONFIG_DIR: "/Users/x/.claude",
    ANTHROPIC_API_KEY: "key",
    ANTHROPIC_BASE_URL: "http://other.example",
    ANTHROPIC_AUTH_TOKEN: "t2",
    BANGER_TOKEN: "t",
    BANGER_PROFILE: "p",
    GH_TOKEN: "g",
    GH_HOST: "h",
    GITHUB_TOKEN: "g",
    SAMPLE_SERVICE_KEY: "k1",
    SAMPLE_SERVICE_CRED: "c1",
    NODE_OPTIONS: "--require x",
    SSH_AUTH_SOCK: "/s",
    XDG_CACHE_HOME: "/cache",
    XDG_CONFIG_HOME: "/Users/x/.config",
    PLAYWRIGHT_BROWSERS_PATH: "/pw",
    BANGER_NO_SANDBOX: "1",
    HTTPS_PROXY: "http://proxy.example:8080",
    NODE_EXTRA_CA_CERTS: "/ca.pem",
    npm_config_registry: "http://registry.example",
    NPM_CONFIG_CACHE: "/npm-cache",
    npm_config__authtoken: "npmtok",
    npm_config_otp: "123456",
  };
  const stages = () => ({ setup: setupEnv(base), generate: generateEnv(base, run, sub), grade: gradeEnv(base, run) });

  it("passes none of the unlisted names to any stage", () => {
    for (const [stage, env] of Object.entries(stages())) {
      for (const name of [
        "SAMPLE_SERVICE_KEY",
        "SAMPLE_SERVICE_CRED",
        "NODE_OPTIONS",
        "SSH_AUTH_SOCK",
        "ANTHROPIC_BASE_URL",
        "ANTHROPIC_AUTH_TOKEN",
        "CLAUDECODE",
        "CLAUDE_CODE_SESSION_ID",
        "CLAUDE_CODE_USE_BEDROCK",
        "GH_TOKEN",
        "GH_HOST",
        "GITHUB_TOKEN",
        "BANGER_TOKEN",
        "BANGER_PROFILE",
      ]) {
        expect(env[name], `${stage} ${name}`).toBeUndefined();
      }
    }
  });

  it("gives credentials to generate only, and an empty API key to no one", () => {
    const { setup, generate, grade } = stages();
    expect(generate).toMatchObject({ ANTHROPIC_API_KEY: "key", CLAUDE_CODE_OAUTH_TOKEN: "oauth" });
    for (const env of [setup, grade]) {
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    }
    for (const env of [setupEnv({ ...base, ANTHROPIC_API_KEY: "" }), generateEnv({ ...base, ANTHROPIC_API_KEY: "" }, run, sub), gradeEnv({ ...base, ANTHROPIC_API_KEY: "" }, run)]) {
      expect("ANTHROPIC_API_KEY" in env).toBe(false);
    }
  });

  it("uses the real HOME and the parent config dir for a subscription, and a per-run one for an API key", () => {
    const { ANTHROPIC_API_KEY: _key, ...subscription } = base;
    const env = generateEnv(subscription, run, sub);
    expect(env).toMatchObject({ HOME: "/Users/x", CLAUDE_CONFIG_DIR: "/Users/x/.claude", CLAUDE_CODE_OAUTH_TOKEN: "oauth" });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(generateEnv(base, run, perRun).CLAUDE_CONFIG_DIR).toBe(`${run}/.claude-config`);
    expect(generateEnv({ PATH: "/bin" }, run, sub).CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(setupEnv(base).CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(gradeEnv(base, run).CLAUDE_CONFIG_DIR).toBeUndefined();
  });

  it("gives the browser variables to generate and grade only, and locale and cache variables to all", () => {
    const { setup, generate, grade } = stages();
    expect(setup.PLAYWRIGHT_BROWSERS_PATH).toBeUndefined();
    expect(setup.BANGER_NO_SANDBOX).toBeUndefined();
    for (const env of [generate, grade]) expect(env).toMatchObject({ PLAYWRIGHT_BROWSERS_PATH: "/pw", BANGER_NO_SANDBOX: "1" });
    for (const env of Object.values(stages())) expect(env).toMatchObject({ XDG_CACHE_HOME: "/cache", LANG: "en_US.UTF-8", LC_ALL: "C" });
    expect("XDG_CACHE_HOME" in generateEnv({ PATH: "/bin" }, run, sub)).toBe(false);
  });

  it("passes npm_config_ names to setup only, and only the five listed", () => {
    const { setup, generate, grade } = stages();
    expect(setup).toMatchObject({ HTTPS_PROXY: "http://proxy.example:8080", NODE_EXTRA_CA_CERTS: "/ca.pem", npm_config_registry: "http://registry.example", NPM_CONFIG_CACHE: "/npm-cache" });
    expect(setup.npm_config__authtoken).toBeUndefined();
    expect(setup.npm_config_otp).toBeUndefined();
    for (const env of [generate, grade]) {
      expect(env).toMatchObject({ HTTPS_PROXY: "http://proxy.example:8080", NODE_EXTRA_CA_CERTS: "/ca.pem" });
      expect(Object.keys(env).some((n) => n.toLowerCase().startsWith("npm_config_"))).toBe(false);
    }
  });

  it("forces the run-dir values on generate and grade, and the auto-memory switch on generate only", () => {
    const { setup, generate, grade } = stages();
    for (const env of [generate, grade]) {
      expect(env).toMatchObject({
        BANGER_HOST: "http://127.0.0.1:9",
        BANGER_NO_UPDATE_CHECK: "1",
        TMPDIR: `${run}/.tmp`,
        XDG_CONFIG_HOME: `${run}/.config`,
        GH_CONFIG_DIR: `${run}/.config/gh`,
        PATH: `${run}/.shim:${run}/node_modules/.bin:/usr/bin:/bin`,
      });
    }
    expect(generate.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1");
    expect(grade.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBeUndefined();
    for (const name of ["BANGER_HOST", "BANGER_NO_UPDATE_CHECK", "XDG_CONFIG_HOME", "GH_CONFIG_DIR", "CLAUDE_CODE_DISABLE_AUTO_MEMORY"]) expect(setup[name], name).toBeUndefined();
    expect(setup.PATH).toBe("/usr/bin:/bin");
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
        onStdoutLine: () => {},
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
