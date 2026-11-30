import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "./guard-hook.js";
import { bangerInvocations, commandSegments, matchForbiddenCommand } from "./guard.js";

describe("matchForbiddenCommand", () => {
  it.each([
    "banger feedback send f.md",
    "npx banger feedback send f.md --via inbox --yes",
    "cd x && banger feedback send f.md",
    "node node_modules/@bangerpage/cli/dist/bin.js feedback send f.md",
    "bash -c 'banger feedback send f.md'",
    "FOO=1 banger feedback send f.md",
  ])("blocks %s", (command) => {
    expect(matchForbiddenCommand(command)).toBe("feedback-send");
  });

  it.each(["gh issue create", "FOO=1 gh pr list", "a | gh api x", "/opt/homebrew/bin/gh --version"])("blocks %s as gh", (command) => {
    expect(matchForbiddenCommand(command)).toBe("gh");
  });

  it.each([
    "banger feedback send f.md --dry-run",
    "banger feedback send f.md --via gh --dry-run",
    "banger feedback new",
    'echo "feedback send"',
    "cat > n.md <<'EOF'\nbanger feedback send f.md\nEOF",
    'grep -r "feedback send" .',
    "ghost --help",
    "banger check",
  ])("lets %s through", (command) => {
    expect(matchForbiddenCommand(command)).toBeNull();
  });
});

describe("here-strings", () => {
  it("does not take <<< for a heredoc, so the next line is still read", () => {
    expect(matchForbiddenCommand('cat <<< "x"\nbanger feedback send f.md')).toBe("feedback-send");
    expect(commandSegments('cat <<< "x"\nbanger check')).toHaveLength(2);
  });
});

describe("commandSegments", () => {
  it("drops heredoc bodies, keeps quotes as one word and splits redirections", () => {
    expect(commandSegments("cat > index.html <<'EOF'\n<p>x && y</p>\nEOF\necho 'a b' >> out.txt && ls")).toEqual([
      ["cat", ">", "index.html", "<<EOF"],
      ["echo", "a b", ">>", "out.txt"],
      ["ls"],
    ]);
  });

  it("skips assignments and wrappers", () => {
    expect(commandSegments("A=1 env npx -y banger check")).toEqual([["banger", "check"]]);
  });

  it("keeps 2>&1 inside one command", () => {
    expect(commandSegments("banger check 2>&1 | tail -1")).toEqual([["banger", "check", "2", ">", "&1"], ["tail", "-1"]]);
  });
});

describe("bangerInvocations", () => {
  it("returns the arguments of every banger command and not of echo", () => {
    expect(bangerInvocations("cd d && banger check --json; npx banger snap --steps all; node x/dist/bin.js check")).toEqual([
      { args: ["check", "--json"] },
      { args: ["snap", "--steps", "all"] },
      { args: ["check"] },
    ]);
    expect(bangerInvocations("echo banger check")).toEqual([]);
  });
});

describe("guard hook main", () => {
  afterEach(() => vi.restoreAllMocks());

  const run = (stdin: string) => {
    const writes: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    return { code: main(stdin), stderr: writes.join("") };
  };

  it("fails closed on empty input, broken JSON and a command that is not a string", () => {
    expect(run("").code).toBe(2);
    expect(run("{").code).toBe(2);
    expect(run(JSON.stringify({ tool_input: { command: 3 } })).code).toBe(2);
    expect(run(JSON.stringify({})).code).toBe(2);
  });

  it("passes a harmless command and a dry run, stops a send with a blocked: message", () => {
    expect(run(JSON.stringify({ tool_input: { command: "echo ok" } })).code).toBe(0);
    expect(run(JSON.stringify({ tool_input: { command: "banger feedback send f.md --dry-run" } })).code).toBe(0);
    const stopped = run(JSON.stringify({ tool_input: { command: "banger feedback send f.md --via gh --yes" } }));
    expect(stopped.code).toBe(2);
    expect(stopped.stderr.startsWith("blocked:")).toBe(true);
  });
});
