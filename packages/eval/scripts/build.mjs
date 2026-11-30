import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
rmSync(join(pkgRoot, "dist"), { recursive: true, force: true });

const common = {
  absWorkingDir: pkgRoot,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  sourcemap: true,
};

await build({ ...common, entryPoints: ["src/cli.ts"], outfile: "dist/cli.js" });
// Copied alone into every run dir, so it must not import anything outside node: builtins.
await build({ ...common, entryPoints: ["src/guard-hook.ts"], outfile: "dist/guard.mjs" });
