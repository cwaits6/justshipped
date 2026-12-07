// SPDX-License-Identifier: Apache-2.0
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("../../dist/justshipped.js", import.meta.url));

let repo: FixtureRepo;
let studio: ChildProcess | undefined;
let browser: Browser | undefined;

/** Runs the built CLI in the fixture repository, as an argv array with no shell. */
const cli = (args: string[]) =>
  promisify(execFile)(process.execPath, [CLI, ...args], { cwd: repo.dir });

beforeAll(async () => {
  if (!existsSync(CLI)) throw new Error("Build the CLI first: bun run build");
  repo = await buildFixtureRepo("v-tags");
  await writeFile(join(repo.dir, "justshipped.config.yaml"), "app:\n  name: Pebble\n");
  await cli(["generate", "--no-ai", "--to", "v1.1.0"]);
});
afterAll(async () => {
  await browser?.close();
  studio?.kill("SIGINT");
  await repo?.cleanup();
});

/** Starts `justshipped studio` on a free port and resolves with the link it prints, token and all. */
function startStudio(): Promise<string> {
  const child = spawn(process.execPath, [CLI, "studio", "--port", "0"], {
    cwd: repo.dir,
    stdio: ["ignore", "pipe", "pipe"],
  });
  studio = child;
  return new Promise((resolve, reject) => {
    let output = "";
    const read = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      // Output can arrive in pieces: wait for the whole token and what ends the link.
      const url = /(http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]{43})(?=\s)/.exec(output)?.[1];
      if (url !== undefined) resolve(url);
    };
    child.stdout?.on("data", read);
    child.stderr?.on("data", read);
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`The studio stopped (${code}): ${output}`)));
  });
}

it("moves a change on the review in the browser, and the override lands in release.json", async () => {
  const url = await startStudio();
  browser = await chromium.launch();
  const page = await browser.newPage();
  // The earlier sorting route leads to the review.
  await page.goto(`${url}#/releases/1.1.0/sorting`);

  // The review names a change in plain words, without its commit prefix.
  const row = page.locator("li.change", { hasText: /weekly habit summary/i });
  const changeId = await row.getAttribute("data-change-id");
  expect(changeId).toBeTruthy();
  // Keyboard only: open the row's move choices and put it with the small fixes.
  await row.getByRole("button", { name: /^Move/ }).focus();
  await page.keyboard.press("Enter");
  await row.getByRole("button", { name: "Put it with the small fixes" }).focus();
  await page.keyboard.press("Enter");

  const overrides = async () =>
    JSON.parse(await readFile(join(repo.dir, "releases", "1.1.0", "release.json"), "utf8"))
      .overrides as unknown[];
  await expect
    .poll(overrides, { timeout: 15_000 })
    .toEqual([{ kind: "classification", changeId, audience: "public", folded: true }]);
});
