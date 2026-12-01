import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MARKER } from "./commands/skill.js";
import { checkSkill, compareVersions } from "./skill-check.js";

let dir: string;
let output: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "banger-skill-check-"));
  output = "";
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function skill(name: string, version?: string): string {
  const dest = join(dir, name);
  mkdirSync(dest, { recursive: true });
  writeFileSync(join(dest, "SKILL.md"), "# skill\n");
  if (version !== undefined) writeFileSync(join(dest, MARKER), `${version}\n`);
  return dest;
}

function run(dests: string[], opts: { interactive?: boolean; answers?: string[]; env?: NodeJS.ProcessEnv; current?: string } = {}) {
  const answers = [...(opts.answers ?? [])];
  const ask = vi.fn(async (_question: string) => answers.shift() ?? "");
  const install = vi.fn((dest: string) => writeFileSync(join(dest, MARKER), `${opts.current ?? "0.4.0"}\n`));
  const done = checkSkill({
    current: opts.current ?? "0.4.0",
    env: opts.env ?? {},
    interactive: opts.interactive ?? true,
    places: dests.map((dest) => ({ dest, command: `install ${dest}` })),
    cacheFile: join(dir, "cache", "skill-check.json"),
    ask,
    install,
    write: (text) => {
      output += text;
    },
  });
  return { done, ask, install };
}

describe("compareVersions", () => {
  it.each([
    ["0.3.1", "0.4.0", -1],
    ["0.4.0-rc.1", "0.4.0", -1],
    ["0.4.0-rc.2", "0.4.0-rc.10", -1],
    ["0.4.0-rc.1", "0.4.0-rc.1", 0],
    ["1.0.0", "0.9.9", 1],
    ["0.4.0-beta", "0.4.0-rc.1", -1],
  ])("%s vs %s", (a, b, sign) => {
    expect(Math.sign(compareVersions(a, b)!)).toBe(sign);
  });

  it("is undefined for something that is not a version", () => {
    expect(compareVersions("dev", "0.4.0")).toBeUndefined();
  });
});

describe("checkSkill", () => {
  it("asks about an older skill and updates it on yes (Enter)", async () => {
    const dest = skill("user", "0.3.1-rc.5");
    const { done, ask, install } = run([dest], { answers: [""] });
    await done;
    expect(ask.mock.calls[0]![0]).toContain("0.3.1-rc.5, older than this banger (0.4.0)");
    expect(install).toHaveBeenCalledWith(dest);
    expect(output).toContain("updated the skill");
  });

  it("leaves a skill as new as the CLI, a newer one, and a folder banger did not write", async () => {
    const { done, ask } = run([skill("same", "0.4.0"), skill("newer", "0.5.0"), skill("foreign"), join(dir, "missing")]);
    await done;
    expect(ask).not.toHaveBeenCalled();
    expect(output).toBe("");
  });

  it("remembers a no until the CLI version changes", async () => {
    const dest = skill("user", "0.3.0");
    const first = run([dest], { answers: ["n"] });
    await first.done;
    expect(first.install).not.toHaveBeenCalled();
    expect(output).toContain("install " + dest);

    const second = run([dest]);
    await second.done;
    expect(second.ask).not.toHaveBeenCalled();

    const next = run([dest], { current: "0.4.1", answers: ["n"] });
    await next.done;
    expect(next.ask).toHaveBeenCalledTimes(1);
  });

  it("prints the command instead of asking when no one can answer", async () => {
    const dest = skill("user", "0.3.0");
    const { done, ask, install } = run([dest], { interactive: false });
    await done;
    expect(ask).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    expect(output).toBe(`banger: the skill in ${dest} is 0.3.0, older than this banger (0.4.0); update it with: install ${dest}\n`);
    expect(existsSync(join(dir, "cache"))).toBe(false);
  });

  it.each([{ CI: "1" }, { BANGER_NO_UPDATE_CHECK: "1" }, { NO_UPDATE_NOTIFIER: "1" }])("is off with %o", async (env) => {
    const { done, ask } = run([skill("user", "0.3.0")], { env, interactive: false });
    await done;
    expect(ask).not.toHaveBeenCalled();
    expect(output).toBe("");
  });

  it("reports a failed update in one line and keeps going", async () => {
    const a = skill("a", "0.3.0");
    const b = skill("b", "0.3.0");
    const answers = ["y", "y"];
    let calls = 0;
    await checkSkill({
      current: "0.4.0",
      env: {},
      interactive: true,
      places: [a, b].map((dest) => ({ dest, command: "x" })),
      cacheFile: join(dir, "cache.json"),
      ask: async () => answers.shift() ?? "",
      install: () => {
        calls++;
        if (calls === 1) throw new Error("disk full");
      },
      write: (text) => {
        output += text;
      },
    });
    expect(output).toContain(`could not update the skill in ${a}: disk full`);
    expect(output).toContain(`updated the skill in ${b}`);
    expect(readFileSync(join(a, MARKER), "utf8").trim()).toBe("0.3.0");
  });
});
