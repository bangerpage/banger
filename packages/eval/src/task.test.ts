import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EvalError } from "./errors.js";
import { COMMON_SUFFIX, fullPrompt, loadTasks, taskHash } from "./task.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "eval-tasks-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const def = (over: Record<string, unknown> = {}) => ({
  id: "t",
  title: "T",
  prompt: "p",
  copy: ["source"],
  expect: { minStops: 2, mustInclude: ["x"] },
  ...over,
});

function makeTask(id: string, json: unknown): string {
  const root = join(dir, id);
  mkdirSync(join(root, "source"), { recursive: true });
  writeFileSync(join(root, "source/a.txt"), "a");
  writeFileSync(join(root, "task.json"), JSON.stringify(json));
  return root;
}

describe("loadTasks", () => {
  it("loads valid tasks in id order and filters by --task", () => {
    makeTask("b", def({ id: "b" }));
    makeTask("a", def({ id: "a", expect: { minStops: 1, mustInclude: [], nestedFrames: true } }));
    const all = loadTasks(dir);
    expect(all.map((t) => t.def.id)).toEqual(["a", "b"]);
    expect(all[0]!.def.expect.nestedFrames).toBe(true);
    expect(loadTasks(dir, "b")).toHaveLength(1);
    expect(() => loadTasks(dir, "zzz")).toThrow(EvalError);
  });

  it.each([
    ["copy that leaves the task directory", def({ copy: ["../x"] }), "copy"],
    ["copy that does not exist", def({ copy: ["missing"] }), "copy"],
    ["minStops that is not an integer of 1 or more", def({ expect: { minStops: 0, mustInclude: [] } }), "expect.minStops"],
    ["id that is not the directory name", def({ id: "other" }), "id"],
    ["mustInclude that is not strings", def({ expect: { minStops: 1, mustInclude: [1] } }), "expect.mustInclude"],
    ["missing prompt", def({ prompt: undefined }), "prompt"],
  ])("names the field for a %s", (_name, json, field) => {
    makeTask("t", json);
    try {
      loadTasks(dir);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(EvalError);
      expect((error as EvalError).exitCode).toBe(2);
      expect((error as EvalError).message).toContain(`"${field}"`);
      expect((error as EvalError).message).toContain("task t");
    }
  });
});

describe("taskHash and fullPrompt", () => {
  it("changes with one byte of the material or of task.json and not otherwise", () => {
    const root = makeTask("t", def());
    const task = loadTasks(dir)[0]!;
    const h = taskHash(task);
    expect(taskHash(task)).toBe(h);
    expect(h).toMatch(/^[0-9a-f]{12}$/);
    writeFileSync(join(root, "source/a.txt"), "b");
    expect(taskHash(task)).not.toBe(h);
    writeFileSync(join(root, "source/a.txt"), "a");
    expect(taskHash(task)).toBe(h);
    writeFileSync(join(root, "task.json"), JSON.stringify(def({ title: "Changed" })));
    expect(taskHash(task)).not.toBe(h);
  });

  it("appends the common suffix, which tells the AI not to send feedback", () => {
    expect(fullPrompt(def() as never)).toBe(`p\n\n${COMMON_SUFFIX}`);
    expect(COMMON_SUFFIX).toContain("index.html");
    expect(COMMON_SUFFIX).toContain("banger feedback send");
  });
});
