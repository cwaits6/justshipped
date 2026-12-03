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
const TITLE = "feat: add a weekly habit summary";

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

/** Starts `justshipped studio` on a free port and resolves with the URL it prints. */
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
      const url = /http:\/\/127\.0\.0\.1:\d+\//.exec(output)?.[0];
      if (url !== undefined) resolve(url);
    };
    child.stdout?.on("data", read);
    child.stderr?.on("data", read);
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`The studio stopped (${code}): ${output}`)));
  });
}

it("moves a card in the browser, and the override lands in release.json", async () => {
  const url = await startStudio();
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(`${url}#/releases/1.1.0/sorting`);

  const card = page.locator("li.card", { hasText: TITLE });
  const changeId = await card.getAttribute("data-change-id");
  expect(changeId).toBeTruthy();
  // The keyboard control: the card starts in Public, and Right moves it to Folded.
  await card.locator("button.handle").focus();
  await page.keyboard.press("ArrowRight");

  const overrides = async () =>
    JSON.parse(await readFile(join(repo.dir, "releases", "1.1.0", "release.json"), "utf8"))
      .overrides as unknown[];
  await expect
    .poll(overrides, { timeout: 15_000 })
    .toEqual([{ kind: "classification", changeId, audience: "public", folded: true }]);
});
