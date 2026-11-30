import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadTasks } from "./task.js";

const tasksDir = resolve(dirname(fileURLToPath(import.meta.url)), "../tasks");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe("the real tasks", () => {
  it("has nested-chapters and beyond-frame, each with its copied material present", () => {
    const tasks = loadTasks(tasksDir);
    expect(tasks.map((t) => t.def.id)).toEqual(["beyond-frame", "nested-chapters"]);
    for (const task of tasks) for (const entry of task.def.copy) expect(existsSync(join(task.dir, entry))).toBe(true);
  });

  it("holds only json, svg and png files, all original, with valid PNG signatures and no external hrefs", () => {
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const file of files(tasksDir)) {
      expect([".json", ".svg", ".png"]).toContain(extname(file));
      expect(file.toLowerCase()).not.toContain("banger-mark");
      if (extname(file) === ".png") expect(readFileSync(file).subarray(0, 8).equals(signature)).toBe(true);
      if (extname(file) === ".svg") expect(readFileSync(file, "utf8")).not.toMatch(/href\s*=\s*["']\s*https?:/i);
    }
  });
});
