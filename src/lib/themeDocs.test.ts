import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

it("docs/widget-themes.md matches the contract", () => {
  const run = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "scripts/gen-theme-docs.mjs", "--check"],
    { encoding: "utf8" },
  );
  // Node may print an ExperimentalWarning on stderr; only the exit code and a
  // stale-doc message matter.
  expect(run.status, run.stderr).toBe(0);
});
