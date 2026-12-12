import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { USAGE } from "./bin.js";

const FEATURE_VERSION = "0.4.0";
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

function section(markdown: string, version: string): string {
  const start = markdown.indexOf(`## ${version}`);
  if (start < 0) throw new Error(`no section for ${version}`);
  const next = markdown.indexOf("\n## ", start + 1);
  return markdown.slice(start, next < 0 ? undefined : next);
}

describe("docs mention snap --sheet (AC-DOC-1)", () => {
  const docs: Array<[string, string]> = [
    ["USAGE", USAGE],
    ["README.md", read("../../../README.md")],
    ["README.ja.md", read("../../../README.ja.md")],
    ["packages/cli/README.md", read("../README.md")],
    ["skill/SKILL.md", read("../../../skill/SKILL.md")],
    [`CHANGELOG.md ${FEATURE_VERSION}`, section(read("../../../CHANGELOG.md"), FEATURE_VERSION)],
  ];
  it.each(docs)("%s", (_name, text) => {
    expect(text).toContain("--sheet");
  });

  it("the skill and patterns say a sheet cannot give coordinates or small text", () => {
    expect(read("../../../skill/reference/patterns.md")).toContain("--sheet");
  });
});

describe("docs mention snap --diff (AC-DOC-1)", () => {
  const docs: Array<[string, string]> = [
    ["USAGE", USAGE],
    ["README.md", read("../../../README.md")],
    ["README.ja.md", read("../../../README.ja.md")],
    ["packages/cli/README.md", read("../README.md")],
    ["skill/SKILL.md", read("../../../skill/SKILL.md")],
    [`CHANGELOG.md ${FEATURE_VERSION}`, section(read("../../../CHANGELOG.md"), FEATURE_VERSION)],
  ];
  it.each(docs)("%s", (_name, text) => {
    expect(text).toContain("--diff");
  });
});

describe("docs mention banger time (AC-DOC-1)", () => {
  const docs: Array<[string, string]> = [
    ["README.md", read("../../../README.md")],
    ["README.ja.md", read("../../../README.ja.md")],
    ["packages/cli/README.md", read("../README.md")],
    ["skill/SKILL.md", read("../../../skill/SKILL.md")],
    [`CHANGELOG.md ${FEATURE_VERSION}`, section(read("../../../CHANGELOG.md"), FEATURE_VERSION)],
  ];
  it.each(docs)("%s", (_name, text) => {
    expect(text).toContain("banger time");
  });
  it("USAGE", () => {
    expect(USAGE).toContain("  time [file] [--slot <minutes>]");
  });
});

const PROFILES_VERSION = "0.5.0";

describe("docs mention whoami, profiles and --profile (AC-15)", () => {
  const docs: Array<[string, string]> = [
    ["USAGE", USAGE],
    ["README.md", read("../../../README.md")],
    ["README.ja.md", read("../../../README.ja.md")],
    ["skill/SKILL.md", read("../../../skill/SKILL.md")],
    [`CHANGELOG.md ${PROFILES_VERSION}`, section(read("../../../CHANGELOG.md"), PROFILES_VERSION)],
  ];
  const words = ["whoami", "profiles", "--profile", "BANGER_PROFILE", "--update"];
  it.each(docs)("%s", (_name, text) => {
    for (const word of words) expect(text, word).toContain(word);
  });
});

const PUBLISH_FILES_VERSION = "0.6.0";

describe("docs mention .bangerignore (AC-PUB-12)", () => {
  const docs: Array<[string, string]> = [
    ["USAGE", USAGE],
    ["README.md", read("../../../README.md")],
    ["README.ja.md", read("../../../README.ja.md")],
    ["packages/cli/README.md", read("../README.md")],
    ["skill/SKILL.md", read("../../../skill/SKILL.md")],
    ["skill/reference/publishing.md", read("../../../skill/reference/publishing.md")],
    [`CHANGELOG.md ${PUBLISH_FILES_VERSION}`, section(read("../../../CHANGELOG.md"), PUBLISH_FILES_VERSION)],
  ];
  it.each(docs)("%s", (_name, text) => {
    expect(text).toContain(".bangerignore");
  });
});

describe("docs mention the platform contract of publish (AC-PC-19)", () => {
  const readme = read("../../../README.md");
  const readmeJa = read("../../../README.ja.md");
  const skill = read("../../../skill/SKILL.md");
  const publishing = read("../../../skill/reference/publishing.md");
  const changelog = section(read("../../../CHANGELOG.md"), PUBLISH_FILES_VERSION);
  const withBaseVersion: Array<[string, string]> = [
    ["USAGE", USAGE],
    ["README.md", readme],
    ["README.ja.md", readmeJa],
    ["skill/SKILL.md", skill],
    ["skill/reference/publishing.md", publishing],
    [`CHANGELOG.md ${PUBLISH_FILES_VERSION}`, changelog],
  ];
  it.each(withBaseVersion)("%s mentions --base-version", (_name, text) => {
    expect(text).toContain("--base-version");
  });
  it.each([
    ["README.md", readme],
    ["publishing.md", publishing],
    ["CHANGELOG.md", changelog],
  ])("%s mentions .mjs", (_name, text) => {
    expect(text).toContain(".mjs");
  });
  it.each([
    ["README.md", readme],
    ["README.ja.md", readmeJa],
    ["publishing.md", publishing],
  ])("%s says what --strict, an update and HTML cover", (_name, text) => {
    expect(text).toContain("deck.pdf");
    expect(text).toContain("banger check");
    expect(text).toContain("index.html");
    expect(text).toContain("--strict");
    expect(text).toContain(".banger/deck.json");
  });
});

describe("docs mention recovering a publish and the moved credentials file (AC-RC-22)", () => {
  const docs: Array<[string, string]> = [
    ["README.md", read("../../../README.md")],
    ["README.ja.md", read("../../../README.ja.md")],
    [`CHANGELOG.md ${PUBLISH_FILES_VERSION}`, section(read("../../../CHANGELOG.md"), PUBLISH_FILES_VERSION)],
  ];
  it.each(docs)("%s", (_name, text) => {
    expect(text).toContain("credentials.json.corrupt-");
    expect(text).toContain("pending");
  });
  it("skill/SKILL.md", () => {
    expect(read("../../../skill/SKILL.md")).toContain("同じコマンドをもう一度実行する");
  });
});
