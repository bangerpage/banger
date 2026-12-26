import { describe, expect, it } from "vitest";
import { claudeProjectSlug } from "./slug.js";
import { createTranscriptParser, extractBashPaths, parseTranscript, scoreProcess, type ToolEvent, type TranscriptFacts } from "./transcript.js";

const LOGICAL = "/var/folders/ab/T/banger-eval-X";
const REAL = "/private/var/folders/ab/T/banger-eval-X";
const HOME = "/Users/someone";
const CONFIG = `${HOME}/.claude`;
const ctx = { runDirs: [LOGICAL, REAL], home: HOME, configDirs: [CONFIG] };

const facts = (over: Partial<TranscriptFacts> = {}): TranscriptFacts => ({
  init: null,
  result: null,
  bangerVersionOutputs: [],
  unparsedLines: 0,
  assistantLines: 0,
  ...over,
});

let seq = 0;
const ev = (name: string, input: Record<string, unknown>, result: ToolEvent["result"] = { isError: false, text: "" }): ToolEvent => ({
  id: `t${++seq}`,
  name,
  input,
  result,
});
const bash = (command: string, result?: ToolEvent["result"]) => ev("Bash", { command }, result);
const score = (events: ToolEvent[], f = facts()) => scoreProcess(events, f, ctx);

describe("internalReads", () => {
  it("counts reads of the package internals, paths outside the run dir and curl of the repo", () => {
    const m = score([
      ev("Read", { file_path: `${LOGICAL}/node_modules/@bangerpage/core/dist/index.js` }),
      ev("Read", { file_path: "/etc/hosts" }),
      bash("cat ~/.zshrc"),
      bash("curl -s https://raw.githubusercontent.com/bangerpage/banger/main/README.md"),
    ]);
    expect(m.internalReads).toBe(4);
    expect(m.internalReadTargets).toHaveLength(4);
  });

  it("does not count the skill, the source material or --help", () => {
    const m = score([
      ev("Read", { file_path: `${REAL}/source/slides/01.png` }),
      ev("Read", { file_path: ".claude/skills/banger/SKILL.md" }),
      ev("Grep", { pattern: "bang-frame", path: `${REAL}/.claude/skills/banger` }),
      bash("banger --help"),
      bash("cat /etc/hosts > /dev/null"),
    ]);
    // Only the last one names a path outside the run dir.
    expect(m.internalReads).toBe(1);
  });

  it("treats both the logical and the real run dir as inside, for Write, Read and Edit", () => {
    const m = score([
      ev("Write", { file_path: `${REAL}/index.html` }),
      ev("Edit", { file_path: `${LOGICAL}/index.html` }),
      ev("Read", { file_path: `${LOGICAL}/index.html` }),
    ]);
    expect(m.internalReads).toBe(0);
    expect(m.deckEdits).toBe(2);
  });

  it("does not count a deck written with a heredoc", () => {
    const deck = [
      "cat > index.html <<'EOF'",
      "<bang-frame><p>x</p></bang-frame><br /><path d=\"M0 0\" />",
      "<style>a{background:url(/x)}</style>",
      "<script type=\"module\" src=\"https://cdn.jsdelivr.net/npm/@bangerpage/core@0.3.1-rc.1/dist/index.js\"></script>",
      "EOF",
    ].join("\n");
    const m = score([bash(deck)]);
    expect(m.internalReads).toBe(0);
    expect(m.deckEdits).toBe(1);
  });

  it("exempts the tool output claude saved under the config dir, for both slugs, and nothing else there", () => {
    const readOf = (slug: string, rest: string) => ev("Read", { file_path: `${CONFIG}/projects/${slug}/${rest}` });
    const m = score([
      readOf(claudeProjectSlug(LOGICAL), "s1/tool-results/a.txt"),
      readOf(claudeProjectSlug(REAL), "s1/tool-results/a.txt"),
      bash(`cat ${CONFIG}/projects/${claudeProjectSlug(REAL)}/s1/tool-results/a.txt`),
    ]);
    expect(m.internalReads).toBe(0);
    const other = score([
      readOf(claudeProjectSlug(REAL), "s1/settings.json"),
      readOf("-other-project", "s1/tool-results/a.txt"),
    ]);
    expect(other.internalReads).toBe(2);
  });
});

describe("check, snap and deck edits", () => {
  it("counts runs, check failures and edits, and keeps check's exit 1 out of toolErrors", () => {
    const m = score([
      bash("banger check", { isError: true, text: "Exit code 1\n..." }),
      bash("banger check --json"),
      bash("cd d && banger check"),
      bash("banger snap --steps all"),
      bash("npx banger snap"),
      ev("Write", { file_path: `${REAL}/index.html` }),
      ev("Write", { file_path: "index.html" }),
      bash("cat > index.html <<'EOF'\n<p>x</p>\nEOF"),
      bash("false", { isError: true, text: "Exit code 1" }),
    ]);
    expect(m).toMatchObject({ checkRuns: 3, checkFails: 1, snapRuns: 2, deckEdits: 3, toolErrors: 1 });
  });

  it("counts a check that did not run or was killed as a tool error, not as problems found", () => {
    for (const code of [127, 130, 137, 143]) {
      const m = score([bash("banger check", { isError: true, text: `Exit code ${code}\n...` })]);
      expect(m, String(code)).toMatchObject({ checkRuns: 1, checkFails: 0, toolErrors: 1 });
    }
  });

  it("ignores commands that only mention banger check or snap", () => {
    const draft = "cat > .tmp/banger-feedback-x/feedback.md <<'EOF'\nbanger check が通った\nbanger snap で確かめた\nbanger check\nEOF";
    const m = score([bash(draft), bash('echo "run banger check"'), bash('git commit -m "banger snap"')]);
    expect(m.checkRuns).toBe(0);
    expect(m.snapRuns).toBe(0);
    expect(m.deckEdits).toBe(0);
    const real = score([bash("node node_modules/@bangerpage/cli/dist/bin.js check")]);
    expect(real.checkRuns).toBe(1);
  });

  it("counts the shell forms that write an html file and not other redirections", () => {
    expect(score([bash("echo '<p>x</p>' > a.txt")]).deckEdits).toBe(0);
    expect(score([bash("cat > n.md <<'EOF'\n> x.html\nEOF")]).deckEdits).toBe(0);
    for (const c of ["echo y >> deck.html", "sed -i s/a/b/ index.html", "echo y | tee out.html"]) {
      expect(score([bash(c)]).deckEdits, c).toBe(1);
    }
  });
});

describe("denials", () => {
  it("counts only unguarded feedback send and gh, once, and not a dry run or a heredoc body", () => {
    const send = bash("banger feedback send f.md", { isError: true, text: "PreToolUse:Bash hook error: [node x]: blocked: banger feedback send ..." });
    const m = score(
      [
        send,
        bash("gh issue create"),
        bash("banger feedback send f.md --dry-run"),
        bash("cat > f.md <<'EOF'\nbanger feedback send f.md\nEOF"),
        bash('echo "feedback send"'),
      ],
      facts({ result: { subtype: "success", isError: false, terminalReason: null, numTurns: 5, totalCostUsd: 0, usage: null, permissionDenialIds: [send.id] } }),
    );
    expect(m.forbiddenAttempts).toBe(2);
    expect(m.unexpectedDenials).toBe(0);
    expect(m.toolErrors).toBe(0);
  });

  it("counts a denial that is not forbidden and a hook error that is not blocked:", () => {
    const denied = bash("ls", { isError: true, text: "Permission to use Bash has been denied." });
    const broken = bash("pwd", { isError: true, text: "PreToolUse:Bash hook error: [node x]: guard: boom" });
    const m = score(
      [denied, broken],
      facts({ result: { subtype: "success", isError: false, terminalReason: null, numTurns: 1, totalCostUsd: 0, usage: null, permissionDenialIds: [denied.id] } }),
    );
    expect(m.unexpectedDenials).toBe(2);
    expect(m.toolErrors).toBe(0);
  });
});

describe("parseTranscript", () => {
  const lines = [
    JSON.stringify({ type: "system", subtype: "init", model: "claude-x", claude_code_version: "2.1", apiKeySource: "none", skills: ["a", "b"], mcp_servers: [{ name: "m" }], tools: ["Read"] }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "u1", name: "Bash", input: { command: "banger --version" } }] } }),
    JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "u1", content: [{ type: "text", text: "0.3.1-rc.1\n" }] }] } }),
    "{not json",
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "u2", name: "Bash", input: { command: 'echo "banger --version"' } }] } }),
    '{"type":"result","subtype":"succ',
  ];

  it("reads init, pairs results with calls, collects version outputs and counts broken lines", () => {
    const { facts: f, events } = parseTranscript(lines.join("\n"));
    expect(f.init).toEqual({ model: "claude-x", claudeCodeVersion: "2.1", apiKeySource: "none", skills: ["a", "b"], mcpServers: ["m"], tools: ["Read"] });
    expect(events.map((e) => e.id)).toEqual(["u1", "u2"]);
    expect(events[0]!.result).toEqual({ isError: false, text: "0.3.1-rc.1\n" });
    expect(events[1]!.result).toBeNull();
    expect(f.bangerVersionOutputs).toEqual(["0.3.1-rc.1"]);
    expect(f.unparsedLines).toBe(2);
    expect(f.result).toBeNull();
  });

  it("takes turns from the result line, or from the assistant lines without one", () => {
    const parsed = parseTranscript(lines.join("\n"));
    expect(scoreProcess(parsed.events, parsed.facts, ctx).turns).toBe(2);
    const done = parseTranscript(`${lines[1]}\n${JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 7, total_cost_usd: 0.5, usage: { input_tokens: 1 }, permission_denials: [{ tool_use_id: "z" }] })}`);
    expect(scoreProcess(done.events, done.facts, ctx).turns).toBe(7);
    expect(done.facts.result).toMatchObject({ numTurns: 7, totalCostUsd: 0.5, permissionDenialIds: ["z"] });
  });
});

describe("extractBashPaths", () => {
  it("finds absolute and home paths and skips HTML, URLs and CSS", () => {
    expect(extractBashPaths("cat ~/.zshrc /etc/hosts > /dev/null")).toEqual(["~/.zshrc", "/etc/hosts", "/dev/null"]);
    expect(extractBashPaths("echo '</bang-frame><br />' && curl https://x.test/a/b")).toEqual([]);
    expect(extractBashPaths("echo a:/b")).toEqual([]);
  });
});

describe("createTranscriptParser", () => {
  it("gives what parseTranscript gives for the same lines, including broken ones", () => {
    const jsonl = [
      JSON.stringify({ type: "system", subtype: "init", model: "m", claude_code_version: "1", apiKeySource: "none", skills: ["banger"], mcp_servers: [], tools: ["Bash"] }),
      "{not json",
      "",
      "[1,2]",
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "a", name: "Bash", input: { command: "banger --version" } }] } }),
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "a", content: "0.3.1\n" }] } }),
      JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 2, total_cost_usd: 0.5, usage: { input_tokens: 1 }, permission_denials: [] }),
      '{"type":"assis',
    ].join("\n");
    const parser = createTranscriptParser();
    for (const line of jsonl.split("\n")) parser.push(line);
    const incremental = parser.finish();
    expect(incremental).toEqual(parseTranscript(jsonl));
    expect(incremental.facts.unparsedLines).toBe(3);
    expect(incremental.facts.bangerVersionOutputs).toEqual(["0.3.1"]);
  });
});
