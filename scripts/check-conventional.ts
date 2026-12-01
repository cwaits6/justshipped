// SPDX-License-Identifier: Apache-2.0
// Conventional commit check. Usage:
//   bun scripts/check-conventional.ts "<message>"          one message (PR title, commit-msg hook)
//   bun scripts/check-conventional.ts --file <path>        first line of a file (commit-msg hook)
//   bun scripts/check-conventional.ts --range <base>..<head>   every commit subject in a range
import { readFileSync } from "node:fs";
import { isConventional } from "./conventional";

function subjects(): string[] {
  const args = process.argv.slice(2);
  if (args[0] === "--file" && args[1]) return [readFileSync(args[1], "utf8").split("\n")[0] ?? ""];
  if (args[0] === "--range" && args[1]) {
    // NUL before each subject, so a commit with an empty subject still yields an entry.
    const proc = Bun.spawnSync(["git", "log", "--no-merges", "--format=%x00%s", args[1]]);
    if (!proc.success) {
      console.error(`git log ${args[1]} failed:\n${proc.stderr.toString()}`);
      process.exit(1);
    }
    return proc.stdout
      .toString()
      .split("\0")
      .slice(1)
      .map((s) => s.replace(/\n$/, ""));
  }
  return [args.join(" ")];
}

const bad = subjects().filter((s) => !isConventional(s));
if (bad.length) {
  console.error("Not a conventional commit (type(scope)!: description):");
  for (const s of bad) console.error(`  ${s}`);
  console.error("Types: feat fix perf deps revert docs chore ci build refactor test style");
  process.exit(1);
}
console.log("conventional ok");
