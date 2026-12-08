// SPDX-License-Identifier: Apache-2.0
// Captures Pebble's demo app (examples/pebble/app) with the playwright screenshot renderer, the
// one `outputs.screenshots` names in the example's config, and keeps each capture in
// examples/pebble/screenshots/. The sample bundle's test replays these files in place of a
// browser, so it stays offline and the same on every run. Run it again after changing the app:
//
//   bun --conditions=source scripts/pebble-screenshots.ts
//
// Needs playwright-core (installed with the workspace) and its Chromium
// (`bunx playwright-core install chromium`).
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { Config } from "../packages/sdk/src/index";
import { playwrightRenderer } from "../plugins/renderer-playwright/src/index";

const EXAMPLE = fileURLToPath(new URL("../examples/pebble", import.meta.url));

/** Each route of the demo app, and the file its capture is kept in. */
export const PEBBLE_SCREENS: Record<string, string> = {
  "/": "today.png",
  "/streaks": "streaks.png",
  "/check-in": "check-in.png",
};

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
};

/** The file a request path is served from: the app's pages, its stylesheet, fonts and logo. */
function fileFor(path: string): string | undefined {
  if (path === "/") return join(EXAMPLE, "app", "index.html");
  const page = /^\/([a-z-]+)(?:\.html)?$/.exec(path);
  if (page !== null) return join(EXAMPLE, "app", `${page[1]}.html`);
  if (path === "/styles.css") return join(EXAMPLE, "app", "styles.css");
  const asset = /^\/(fonts|brand)\/([A-Za-z0-9-]+\.(?:ttf|svg))$/.exec(path);
  if (asset !== null) return join(EXAMPLE, asset[1] as string, asset[2] as string);
  return undefined;
}

async function main(): Promise<void> {
  const config = Config.parse(
    parse(await readFile(join(EXAMPLE, "justshipped.config.yaml"), "utf8")),
  );
  const entry = config.outputs.screenshots;
  if (entry === undefined) throw new Error("The example's config has no outputs.screenshots");
  const { plugin: _plugin, id: _id, ...rest } = entry;
  const settings = playwrightRenderer.settings.parse(rest);

  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const file = fileFor(path);
    if (file === undefined) {
      response.writeHead(404).end();
      return;
    }
    readFile(file).then(
      (body) => {
        response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "text/plain" });
        response.end(body);
      },
      () => response.writeHead(404).end(),
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const env: Record<string, string> = { [settings.base_url_env]: `http://127.0.0.1:${port}` };
  const ctx = {
    cwd: process.cwd(),
    env: (name: string) => env[name],
    fetch,
    signal: new AbortController().signal,
    logger: {
      debug: () => {},
      info: (message: string) => console.log(message),
      warn: (message: string) => console.warn(message),
      error: (message: string) => console.error(message),
    },
  };
  try {
    for (const [route, name] of Object.entries(PEBBLE_SCREENS)) {
      const rendered = await playwrightRenderer.render(
        ctx as never,
        {
          template: "screenshot",
          fields: { route, site: config.app.site ?? "" },
          width: 0,
          height: 0,
        },
        settings,
      );
      const bytes = rendered.files[0]?.bytes;
      if (bytes === undefined) throw new Error(`No capture for ${route}`);
      await writeFile(join(EXAMPLE, "screenshots", name), bytes);
      console.log(`examples/pebble/screenshots/${name} (${route})`);
    }
  } finally {
    server.close();
  }
}

if (import.meta.main) await main();
