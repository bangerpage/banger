import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checksumProblems,
  classifyView,
  distTag,
  integrityOf,
  main,
} from "./release-publish.mjs";

const script = join(
  dirname(fileURLToPath(import.meta.url)),
  "release-publish.mjs",
);
const VERSION = "0.6.0-rc.1";

let dir = "";
let coreFile = "";
let cliFile = "";
let coreIntegrity = "";
let cliIntegrity = "";

before(() => {
  dir = mkdtempSync(join(tmpdir(), "release-publish-test-"));
  coreFile = join(dir, `bangerpage-core-${VERSION}.tgz`);
  cliFile = join(dir, `bangerpage-cli-${VERSION}.tgz`);
  writeFileSync(coreFile, "core bytes");
  writeFileSync(cliFile, "cli bytes");
  coreIntegrity = integrityOf(coreFile);
  cliIntegrity = integrityOf(cliFile);
});
after(() => rmSync(dir, { recursive: true, force: true }));

const absent = {
  status: 1,
  stdout: JSON.stringify({
    error: { code: "E404", summary: "No match found" },
  }),
};
const present = (integrity) => ({
  status: 0,
  stdout: JSON.stringify(integrity),
});
const failure = (code) => ({
  status: 1,
  stdout: JSON.stringify({ error: { code, summary: `boom ${code}` } }),
});

/** A fake npm: `views` maps a spec to a view result; `publishStatus` maps a file name to its exit code. */
function harness(views, publishStatus = {}) {
  const publishes = [];
  const out = [];
  const err = [];
  const runNpm = (args) => {
    if (args[0] === "view") return { stderr: "", ...views[args[1]] };
    publishes.push(args);
    const name = args[1].split("/").pop();
    return {
      status: publishStatus[name] ?? 0,
      stdout: `published ${name}`,
      stderr: "",
    };
  };
  const log = { out: (t) => out.push(t), err: (t) => err.push(t) };
  return { runNpm, log, publishes, out, err };
}

/** What the build job hands over: `sha256sum` of every file in `directory`. */
const checksumsOf = (directory) =>
  readdirSync(directory)
    .map((name) => `${createHash("sha256").update(readFileSync(join(directory, name))).digest("hex")}  ${name}\n`)
    .join("");

function run(h, version = VERSION, directory = dir, checksums = checksumsOf(directory)) {
  return main([version, directory], { runNpm: h.runNpm, log: h.log, env: { RELEASE_SHA256: checksums } });
}

const core = `@bangerpage/core@${VERSION}`;
const cli = `@bangerpage/cli@${VERSION}`;

describe("release-publish", () => {
  it("distTag follows the prerelease part", () => {
    assert.equal(distTag("0.6.0-rc.1"), "next");
    assert.equal(distTag("0.6.0"), "latest");
  });

  it("AC-5 publishes both packages when npm answers E404 for both", () => {
    const h = harness({ [core]: absent, [cli]: absent });
    assert.equal(run(h), 0);
    assert.deepEqual(
      h.publishes.map((a) => a[1]),
      [coreFile, cliFile],
    );
  });

  const unknowns = [
    ["ECONNRESET", failure("ECONNRESET")],
    ["E503", failure("E503")],
    ["E401", failure("E401")],
    ["E403", failure("E403")],
    ["E429", failure("E429")],
    ["non-JSON stdout", { status: 1, stdout: "npm error something" }],
    ["exit 0 with empty output", { status: 0, stdout: "" }],
  ];
  for (const [label, result] of unknowns) {
    it(`AC-5 publishes nothing when npm view gives ${label}`, () => {
      const h = harness({ [core]: result, [cli]: absent });
      assert.equal(run(h), 1);
      assert.equal(h.publishes.length, 0);
      const text = h.err.join("\n");
      assert.match(text, /cannot tell whether/);
      if (/^E/.test(label)) assert.ok(text.includes(label), text);
    });
  }

  it("AC-6 skips a package whose integrity matches", () => {
    const h = harness({
      [core]: present(coreIntegrity),
      [cli]: present(cliIntegrity),
    });
    assert.equal(run(h), 0);
    assert.equal(h.publishes.length, 0);
    assert.match(
      h.out.join("\n"),
      /already on npm with the same integrity; skipped/,
    );
  });

  it("AC-6 stops with both integrities when they differ", () => {
    const other = "sha512-other";
    const h = harness({ [core]: present(other), [cli]: absent });
    assert.equal(run(h), 1);
    assert.equal(h.publishes.length, 0);
    const text = h.err.join("\n");
    assert.ok(text.includes(coreIntegrity) && text.includes(other), text);
  });

  it("AC-7 publishes only cli when core is already on npm", () => {
    const h = harness({ [core]: present(coreIntegrity), [cli]: absent });
    assert.equal(run(h), 0);
    assert.deepEqual(
      h.publishes.map((a) => a[1]),
      [cliFile],
    );
  });

  it("AC-12 publishes nothing when one package must stop, even if the other is absent", () => {
    for (const second of [present("sha512-other"), failure("ECONNRESET")]) {
      const h = harness({ [core]: absent, [cli]: second });
      assert.equal(run(h), 1);
      assert.equal(h.publishes.length, 0);
    }
  });

  it("AC-13 does not publish cli when the core publish fails", () => {
    const h = harness(
      { [core]: absent, [cli]: absent },
      { [`bangerpage-core-${VERSION}.tgz`]: 1 },
    );
    assert.equal(run(h), 1);
    assert.equal(h.publishes.length, 1);
    assert.match(h.err.join("\n"), /npm publish failed for @bangerpage\/core/);
  });

  it("AC-13 fails without publishing when a tarball is missing", () => {
    const empty = mkdtempSync(join(tmpdir(), "release-publish-empty-"));
    try {
      const h = harness({ [core]: absent, [cli]: absent });
      assert.equal(run(h, VERSION, empty), 1);
      assert.equal(h.publishes.length, 0);
      assert.match(h.err.join("\n"), /tarball missing/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  /** A release directory of its own, and the checksums of what is in it. */
  function release() {
    const directory = mkdtempSync(join(tmpdir(), "release-publish-sums-"));
    writeFileSync(join(directory, `bangerpage-core-${VERSION}.tgz`), "core bytes");
    writeFileSync(join(directory, `bangerpage-cli-${VERSION}.tgz`), "cli bytes");
    writeFileSync(join(directory, "notes.md"), "notes");
    return { directory, checksums: checksumsOf(directory) };
  }

  const tamperings = [
    ["a replaced tarball", (d) => writeFileSync(join(d, `bangerpage-core-${VERSION}.tgz`), "other bytes"), /core-.* differs from the file the build made/],
    ["replaced notes", (d) => writeFileSync(join(d, "notes.md"), "other"), /notes\.md differs/],
    ["an added file", (d) => writeFileSync(join(d, "extra.tgz"), "x"), /not a file the build made: extra\.tgz/],
    ["a removed file", (d) => rmSync(join(d, "notes.md")), /missing: notes\.md/],
  ];
  for (const [label, tamper, message] of tamperings) {
    it(`publishes nothing and fails --verify for ${label}`, () => {
      const { directory, checksums } = release();
      try {
        assert.equal(main(["--verify", directory], { env: { RELEASE_SHA256: checksums } }), 0);
        tamper(directory);
        for (const version of [VERSION, "--verify"]) {
          const h = harness({ [core]: absent, [cli]: absent });
          assert.equal(run(h, version, directory, checksums), 1);
          assert.equal(h.publishes.length, 0);
          assert.match(h.err.join("\n"), message);
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });
  }

  it("publishes nothing without checksums, or with ones it cannot read", () => {
    const { directory } = release();
    try {
      for (const checksums of [undefined, "", "abc  notes.md"]) {
        assert.equal(checksumProblems(directory, checksums).length, 1);
        const h = harness({ [core]: absent, [cli]: absent });
        assert.equal(main([VERSION, directory], { runNpm: h.runNpm, log: h.log, env: { RELEASE_SHA256: checksums } }), 1);
        assert.equal(h.publishes.length, 0);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("returns 2 for a bad version or missing arguments", () => {
    const h = harness({});
    assert.equal(main(["latest", dir], h), 2);
    assert.equal(main([VERSION], h), 2);
  });

  it("classifyView treats exit 0 without a sha512 as unknown", () => {
    assert.equal(
      classifyView({ status: 0, stdout: '"sha1-abc"' }).kind,
      "unknown",
    );
    assert.equal(classifyView({ status: null, stdout: "" }).kind, "unknown");
  });

  it("AC-15 calls the real npm entry with the documented arguments", () => {
    const bin = mkdtempSync(join(tmpdir(), "release-publish-bin-"));
    try {
      const record = join(bin, "calls.jsonl");
      writeFileSync(
        join(bin, "npm"),
        `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
appendFileSync(${JSON.stringify(record)}, JSON.stringify(process.argv.slice(2)) + "\\n");
if (process.argv[2] === "view") {
  process.stdout.write(JSON.stringify({ error: { code: "E404", summary: "No match" } }));
  process.exit(1);
}
`,
      );
      chmodSync(join(bin, "npm"), 0o755);
      for (const [version, tag] of [
        ["0.6.0-rc.1", "next"],
        ["0.6.0", "latest"],
      ]) {
        writeFileSync(
          join(dir, `bangerpage-core-${version}.tgz`),
          "core bytes",
        );
        writeFileSync(join(dir, `bangerpage-cli-${version}.tgz`), "cli bytes");
        const result = spawnSync(process.execPath, [script, version, dir], {
          encoding: "utf8",
          env: {
            ...process.env,
            RELEASE_SHA256: checksumsOf(dir),
            PATH: `${bin}${delimiter}${process.env.PATH}`,
          },
        });
        assert.equal(result.status, 0, result.stderr);
        const calls = readFileSync(record, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l));
        rmSync(record);
        const spec = (n) => `@bangerpage/${n}@${version}`;
        const file = (n) => join(dir, `bangerpage-${n}-${version}.tgz`);
        assert.deepEqual(calls, [
          ["view", spec("core"), "dist.integrity", "--json", "--prefer-online"],
          ["view", spec("cli"), "dist.integrity", "--json", "--prefer-online"],
          ["publish", file("core"), "--access", "public", "--tag", tag],
          ["publish", file("cli"), "--access", "public", "--tag", tag],
        ]);
      }
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});
