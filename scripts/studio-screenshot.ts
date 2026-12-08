// SPDX-License-Identifier: Apache-2.0
// Captures the studio on the Pebble example for the README: the 2.0.0 launch kit at a desktop
// size, in the light and the dark theme, saved as WebP in docs/images/. Run it again after a
// change to the studio or to the example's bundle:
//
//   bun run build:ui
//   bun scripts/studio-screenshot.ts
//
// It starts the studio from source in examples/pebble with no model keys and no global git
// config (so no one's name shows), opens it in playwright-core's Chromium
// (`bunx playwright-core install chromium`) and converts each capture with `cwebp`.
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const EXAMPLE = join(ROOT, "examples", "pebble");
const OUT = join(ROOT, "docs", "images");

/** The subset of playwright-core this script uses. */
interface Page {
  goto(url: string): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  screenshot(options: { path?: string; type?: "png" }): Promise<Uint8Array>;
  addInitScript(script: string): Promise<void>;
}
interface Browser {
  newPage(options: {
    viewport: { width: number; height: number };
    deviceScaleFactor: number;
  }): Promise<Page>;
  close(): Promise<void>;
}

async function loadChromium(): Promise<{ launch(): Promise<Browser> }> {
  // playwright-core is a dependency of the playwright renderer, not of the workspace root.
  const require = createRequire(join(ROOT, "plugins", "renderer-playwright", "package.json"));
  const module = await import(pathToFileURL(require.resolve("playwright-core")).href);
  return module.chromium ?? module.default.chromium;
}

async function freePort(): Promise<number> {
  return await new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => done(port));
    });
  });
}

async function main(): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "studio-shot-"));
  const gitconfig = join(home, "gitconfig");
  await writeFile(gitconfig, "");
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || /_API_KEY$|_TOKEN$|^STUDIO_PASSWORD$/.test(key)) continue;
    env[key] = value;
  }
  env.GIT_CONFIG_GLOBAL = gitconfig;
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.NO_COLOR = "1";

  const port = await freePort();
  const studio = spawn(
    process.execPath,
    [
      "--conditions=source",
      join(ROOT, "packages", "cli", "src", "main.ts"),
      "studio",
      "--port",
      String(port),
    ],
    { cwd: EXAMPLE, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  let browser: Browser | undefined;
  try {
    const url = await new Promise<string>((done, fail) => {
      let output = "";
      const timer = setTimeout(
        () => fail(new Error(`The studio did not start:\n${output}`)),
        30_000,
      );
      const read = (chunk: Buffer): void => {
        output += chunk.toString();
        const found = /http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/.exec(output);
        if (found !== null) {
          clearTimeout(timer);
          done(found[0]);
        }
      };
      studio.stdout.on("data", read);
      studio.stderr.on("data", read);
      studio.once("exit", () => fail(new Error(`The studio stopped:\n${output}`)));
    });

    browser = await (await loadChromium()).launch();
    for (const theme of ["light", "dark"] as const) {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      await page.addInitScript(`localStorage.setItem("justshipped.theme", "${theme}")`);
      await page.goto(url);
      await page.waitForTimeout(2500);
      const png = join(home, `studio-${theme}.png`);
      await page.screenshot({ path: png, type: "png" });
      const name = theme === "light" ? "studio.webp" : "studio-dark.webp";
      await run("cwebp", ["-quiet", "-q", "82", "-m", "6", png, "-o", join(OUT, name)]);
      console.log(`docs/images/${name}`);
    }
  } finally {
    await browser?.close();
    studio.kill();
    await rm(home, { recursive: true, force: true });
  }
}

function run(command: string, args: string[]): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: "inherit" });
    child.once("error", fail);
    child.once("exit", (code) =>
      code === 0 ? done() : fail(new Error(`${command} exited with ${code}`)),
    );
  });
}

if (import.meta.main) await main();
