/**
 * Writes the generated half of `docs/a11y/`.
 *
 * The contrast matrix used to be written by `src/lib/a11y/contrast.test.ts`, as
 * a side effect of running the suite. That made a test run a thing that edits
 * the working tree: `vitest --watch` rewrote the file on every keystroke, a run
 * on a stale branch quietly reverted the checked-in copy, and CI could never
 * fail for a document that had drifted, because the run that would have noticed
 * had already fixed it. Generation belongs to a command you ask for.
 *
 *   npm run a11y:docs            writes the documents
 *   npm run a11y:docs -- --check re-renders and fails on a difference
 *
 * The test now renders the same string and compares it with the checked-in
 * file, so drift fails the suite instead of disappearing into it.
 *
 * Vite loads the module rather than node: the sources are TypeScript with
 * extensionless imports, which is Vite's resolver and not node's, and Vite is
 * already a dependency of this repo.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const DOCS = fileURLToPath(new URL("../docs/a11y/", import.meta.url));
const check = process.argv.includes("--check");

const server = await createServer({
  configFile: false,
  root: fileURLToPath(new URL("..", import.meta.url)),
  appType: "custom",
  logLevel: "error",
  server: { middlewareMode: true },
  // Nothing is served to a browser, so the dependency pre-bundle is work this
  // does not need — and it scans `index.html`, which drags React in and then
  // complains that the server closed under it.
  optimizeDeps: { noDiscovery: true, include: [] },
});

let documents;
try {
  const matrix = await server.ssrLoadModule("/src/lib/a11y/contrastMatrix.ts");
  documents = { "contrast-matrix.md": matrix.matrixMarkdown(matrix.buildMatrix()) };
} finally {
  await server.close();
}

/** Line endings are a checkout setting, not a difference in the document. */
const normalise = (text) => text.replace(/\r\n/g, "\n");

let stale = 0;
for (const [name, contents] of Object.entries(documents)) {
  const path = `${DOCS}${name}`;
  if (!check) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents, "utf8");
    continue;
  }
  let onDisk = null;
  try {
    onDisk = normalise(readFileSync(path, "utf8"));
  } catch {
    onDisk = null;
  }
  if (onDisk === normalise(contents)) continue;
  stale += 1;
  const want = normalise(contents).split("\n");
  const have = (onDisk ?? "").split("\n");
  const at = want.findIndex((line, i) => line !== have[i]);
  console.error(
    onDisk === null
      ? `docs/a11y/${name} is missing.`
      : `docs/a11y/${name} is out of date at line ${at + 1}:\n` +
          `  checked in: ${have[at] ?? "(end of file)"}\n` +
          `  generated:  ${want[at] ?? "(end of file)"}`,
  );
}

if (stale) {
  console.error(`\nRun \`npm run a11y:docs\` and commit the result.`);
  process.exit(1);
}
