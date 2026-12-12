import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main, type MainDeps } from "./cli.js";
import { agentOutput, makeWorld, type World } from "./test-world.js";

let world: World;
afterEach(() => rmSync(world.root, { recursive: true, force: true }));

function setup() {
  world = makeWorld();
  const seen = { guardReads: 0, guardSources: [] as string[] };
  const out: string[] = [];
  const err: string[] = [];
  const deps: Partial<MainDeps> = {
    readGuard: () => {
      seen.guardReads++;
      return "guard source";
    },
    runnerDeps: (source) => {
      seen.guardSources.push(source);
      world.deps.guardSource = source;
      return world.deps;
    },
    resultsDir: join(world.pkg, "results"),
    out: (t) => void out.push(t),
    err: (t) => void err.push(t),
  };
  return { deps, seen, out, err };
}

describe("main run", () => {
  it("reads the guard once for the whole eval, however many runs there are, and passes it on", async () => {
    const h = setup();
    expect(await main(["run", "--n", "3", "--label", "L", "--cli", "0.3.1-rc.1"], h.deps)).toBe(0);
    expect(h.seen.guardReads).toBe(1);
    expect(h.seen.guardSources).toEqual(["guard source"]);
    expect(readFileSync(join(world.pkg, "results/L/t-3/result.json"), "utf8")).toContain('"valid": true');
    expect(world.agentCalls).toHaveLength(3);
  });

  it("returns 1 when a run is invalid and 130 when interrupted", async () => {
    let h = setup();
    world.behavior = { check: { code: 2, stdout: "", stderr: "banger: x" } };
    expect(await main(["run", "--label", "L", "--cli", "0.3.1-rc.1"], h.deps)).toBe(1);
    rmSync(world.root, { recursive: true, force: true });

    h = setup();
    world.setAgent(
      (input) =>
        new Promise((resolve) => {
          input.signal.addEventListener("abort", () => resolve(agentOutput({ exitCode: null, aborted: true, durationSec: 0 })));
          setTimeout(() => world.signals.emit("SIGINT"), 20);
        }),
    );
    expect(await main(["run", "--label", "L", "--cli", "0.3.1-rc.1"], h.deps)).toBe(130);
  });

  it("returns 1 when a process group is left behind, by the agent or by grading", async () => {
    let h = setup();
    world.behavior = { check: { code: 0, stdout: JSON.stringify({ ok: true, stops: 8, warnings: [], failed: [], notes: [] }), stderr: "", leftoverProcesses: true } };
    expect(await main(["run", "--label", "L", "--cli", "0.3.1-rc.1"], h.deps)).toBe(1);
    rmSync(world.root, { recursive: true, force: true });

    h = setup();
    const inner = world.deps.agent;
    world.setAgent(async (i) => ({ ...(await inner(i)), leftoverProcesses: true }));
    expect(await main(["run", "--label", "L", "--cli", "0.3.1-rc.1"], h.deps)).toBe(1);
  });

  it("returns 2 with one eval: line for a usage error and for an environment error", async () => {
    let h = setup();
    expect(await main(["run", "--n", "0"], h.deps)).toBe(2);
    expect(h.err.join("")).toMatch(/^eval: --n must be an integer[^\n]*\n$/);
    expect(h.seen.guardReads).toBe(0);
    expect(await main(["nope"], h.deps)).toBe(2);
    rmSync(world.root, { recursive: true, force: true });

    h = setup();
    world.behavior = { claude: { code: null, stdout: "", stderr: "" } };
    expect(await main(["run", "--label", "L", "--cli", "0.3.1-rc.1"], h.deps)).toBe(2);
    expect(h.err.join("")).toMatch(/^eval: claude is not available/);
  });
});

describe("main compare", () => {
  it("tells that a label has no results with exit 2, and compares two real result sets with exit 0", async () => {
    const h = setup();
    expect(await main(["compare", "A", "B"], h.deps)).toBe(2);
    expect(h.err.join("")).toContain("no results under label A");
    for (const label of ["A", "B"]) expect(await main(["run", "--n", "3", "--label", label, "--cli", "0.3.1-rc.1"], h.deps)).toBe(0);
    h.err.length = 0;
    expect(await main(["compare", "A", "B"], h.deps)).toBe(0);
    expect(h.out.join("")).toContain("== t ==");
  });

  it("refuses with exit 2 and no table when the model differs, and goes on with --force", async () => {
    const h = setup();
    await main(["run", "--n", "3", "--label", "A", "--cli", "0.3.1-rc.1"], h.deps);
    world.agentStdout = world.agentStdout.replace("claude-sonnet-5-5", "claude-opus-5");
    await main(["run", "--n", "3", "--label", "B", "--cli", "0.3.1-rc.1"], h.deps);
    h.out.length = 0;
    expect(await main(["compare", "A", "B"], h.deps)).toBe(2);
    expect(h.out).toEqual([]);
    expect(h.err.join("")).toContain("model differs");
    expect(await main(["compare", "A", "B", "--force"], h.deps)).toBe(0);
    expect(h.out.join("")).toContain("forced:");
  });
});

describe("import", () => {
  it("does not run anything or set an exit code when the module is only imported", async () => {
    const before = process.exitCode;
    await import("./cli.js");
    expect(process.exitCode).toBe(before);
  });
});
