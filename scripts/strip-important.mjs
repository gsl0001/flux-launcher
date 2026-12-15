// Removes `!important` from built-in theme stylesheets, except on lines that
// carry a `/* keep-important: <reason> */` comment. Usage:
//   node scripts/strip-important.mjs src/widget-themes.css src/launcher-themes.css
import { readFileSync, writeFileSync } from "node:fs";

for (const file of process.argv.slice(2)) {
  const before = readFileSync(file, "utf8");
  let removed = 0;
  const after = before
    .split("\n")
    .map((line) => {
      if (line.includes("/* keep-important:")) return line;
      return line.replace(/\s*!important/g, () => {
        removed += 1;
        return "";
      });
    })
    .join("\n");
  writeFileSync(file, after);
  console.log(`${file}: removed ${removed}`);
}
