// SPDX-License-Identifier: Apache-2.0
// Runs `generate` against a repository with the local agent CLI as the model and writes the
// bundle to a folder, so a person can read a real run. No API key is read. Never run in CI.
//
//   bun --conditions=source scripts/real-run.ts <repo> [range] --out <dir> [--provider codex]
//
// `--provider` picks the agent CLI: `claude-code` (the default) or `codex`.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parse, stringify } from "yaml";
import { run } from "../packages/cli/src/run";

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  options: { out: { type: "string" }, provider: { type: "string", default: "claude-code" } },
  allowPositionals: true,
});
const [repoArg, range] = positionals;
if (repoArg === undefined || values.out === undefined || positionals.length > 2) {
  console.error(
    "Usage: bun --conditions=source scripts/real-run.ts <repo> [range] --out <dir> [--provider codex]",
  );
  process.exit(1);
}
const provider = values.provider;
if (provider !== "claude-code" && provider !== "codex") {
  console.error("--provider is claude-code or codex.");
  process.exit(1);
}
const repo = resolve(repoArg);
const out = resolve(values.out);

// The repo's own config, if any, with the model and bundle folder replaced and every text
// output the repo does not set turned on.
const own = join(repo, "justshipped.config.yaml");
const config = (existsSync(own) ? parse(readFileSync(own, "utf8")) : null) ?? {};
const outputs = config.outputs ?? {};
// Model ids written for another provider mean nothing to the agent CLI, which would reject them
// and leave the run on rules, so they are kept only when the repo already uses the agent CLI.
const sameProvider = config.model?.provider === provider;
config.model = { ...config.model, provider };
delete config.model.api_key_env;
delete config.model.base_url;
if (!sameProvider) {
  delete config.model.classify_model;
  delete config.model.write_model;
}
config.outputs = {
  ...outputs,
  bundle_dir: out,
  post: outputs.post ?? { min_importance: 3 },
  social: outputs.social ?? { channels: ["x", "bluesky", "linkedin"] },
  store: outputs.store ?? { app_store: true, play: true },
  feed: outputs.feed ?? { json: true, rss: true },
  email: outputs.email ?? true,
};

const temp = mkdtempSync(join(tmpdir(), "justshipped-real-run-"));
try {
  const file = join(temp, "justshipped.config.yaml");
  writeFileSync(file, stringify(config));
  const result = await run(
    ["generate", ...(range === undefined ? [] : [range]), "--config", file],
    {
      cwd: repo,
      isTTY: process.stdout.isTTY,
    },
  );
  process.stderr.write(result.stderr);
  process.stdout.write(result.stdout);
  process.exitCode = result.code;
} finally {
  rmSync(temp, { recursive: true, force: true });
}
